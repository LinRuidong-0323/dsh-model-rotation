/**
 * Model rotation chain.
 *
 * The decision logic lives here, apart from any Cordis wiring, so it can be
 * exercised offline and so the adapter stays a thin translation layer.
 *
 * A chain is an ordered list of `{provider, model}` routes. The first entry is
 * the request's own target; the rest are fallbacks, tried in order when the
 * previous one fails in a way that another model could plausibly survive.
 *
 * @module chain
 */

/** Failure codes where a different model is worth trying. */
export const RETRYABLE_CODES = Object.freeze([
  // A rejected credential fails identically on the SAME provider, but real
  // chains mix providers behind independent local gateways, each with its own
  // key: when one gateway's key expires, the sibling routes are perfectly
  // healthy and must still be tried. The failed route also earns a cooldown,
  // so a dead route costs one fast attempt per walk, not a loop.
  'AUTH',
  'EMPTY_RESPONSE',
  'RATE_LIMIT',
  'SERVER',
  'TIMEOUT',
  'TRANSPORT',
  'STREAM_CLOSED',
  'MALFORMED_RESPONSE',
  'QUOTA',
  // Different providers disagree about what "too long" means: one counts
  // tokens, another counts characters or includes the system prompt, and the
  // same conversation can be over one vendor's limit and well under another's.
  // Treating it as terminal means a chain whose first route rejects the length
  // never tries the route behind it — which is exactly the case a rotation chain
  // exists to handle.
  'CONTEXT_WINDOW_EXCEEDED',
  // The host binds a prepared call to one dispatch (`dsh-llm`: "a prepared LLM
  // call can only be dispatched once") and also rejects a dispatch whose controls
  // drifted from the resolved config. Either way the failure belongs to the
  // handle, not to the conversation: the NEXT route is prepared with a fresh
  // handle and can still answer.
  //
  // Leaving it unclassified made it terminal by default, so one route's stale
  // handle ended the whole walk — 30 of 40 recorded failures were this code, each
  // one stopping at the first route with the remaining routes never tried.
  'INVALID_PREPARED_CALL',
  // The route's model declares no reasoning vocabulary, or lacks the requested
  // level, so the host refuses before any provider I/O. That is a property of
  // this model, not of the conversation: a later route in the chain advertises
  // the level (the chain vocabulary is a union) and can answer. Seen in the
  // wild as "wb-cn/hy4flash-free does not support reasoning effort max"
  // stopping chain-4 before its DeepSeek-V4.1-Flash fallback was ever tried.
  'UNSUPPORTED_REASONING_EFFORT',
])

/**
 * Codes where another model is pointless or actively harmful.
 *
 * `ABORTED` is the user stopping the turn; the rest are request-shape problems
 * that would fail identically everywhere. `AUTH` is deliberately NOT here —
 * see the comment inside `RETRYABLE_CODES`.
 */
export const TERMINAL_CODES = Object.freeze([
  'ABORTED',
  'INVALID_REQUEST',
  'MODEL_UNSUPPORTED',
  'NO_ADAPTER',
  'UNKNOWN_MODEL',
  'UNSUPPORTED_CONTENT',
])

/**
 * Patterns marking an `INVALID_REQUEST` that is really "this route's model is
 * not available here".
 *
 * A host maps an upstream 400 to `INVALID_REQUEST`, which reads like a broken
 * request — but gateways use 400 for a MODEL the account cannot invoke
 * (Trae/WB: upstream 11102 "model [...] service info not found"). That is a
 * property of this route, not of the conversation: the sibling routes declare
 * the model and answer fine. Seen in the wild as chain-9 stopping dead on
 * `wb-init/deepseek-v4.1-flash-paid` while `wb-proxy/deepseek-v4.1-flash`
 * served the very next turn.
 */
const MODEL_UNAVAILABLE_PATTERN = /11102|service info not found|当前模型不可用|Model unavailable/i

/**
 * Whether a failure should advance the chain.
 *
 * Unknown codes are treated as terminal: guessing "retry elsewhere" for a code
 * this plugin does not understand is how a routing layer turns one clear error
 * into three confusing ones.
 *
 * `INVALID_REQUEST` is terminal UNLESS the message names an unavailable model —
 * a real request-shape error (bad tool schema, bad sampling control) would fail
 * identically everywhere, but a "model not found here" 400 belongs to the one
 * route that does not carry the model.
 * @param {string | undefined} code - failure code from the adapter or stream.
 * @param {unknown} [message] - the raw failure message, when available.
 * @returns {boolean} true when the next route should be tried.
 */
export function shouldFailover(code, message) {
  if (typeof code !== 'string' || code === '') return false
  if (code === 'INVALID_REQUEST' && typeof message === 'string' && MODEL_UNAVAILABLE_PATTERN.test(message)) {
    return true
  }
  if (TERMINAL_CODES.includes(code)) return false
  return RETRYABLE_CODES.includes(code)
}

/** Longest note kept on a route, in characters. */
export const MAX_NOTE_LENGTH = 200

/**
 * Coerce one stored route.
 *
 * `note` is a label the user writes for themselves — "便宜", "强推理", "别用于代码" —
 * so it is carried through untouched apart from trimming and a length cap. It is
 * never sent to a provider: the adapter builds the downstream request from
 * `provider`/`model` plus the resolved controls, so a note cannot leak into a
 * prompt.
 * @param {unknown} raw - a stored chain entry.
 * @returns {{provider: string, model: string, note?: string} | undefined} the route, or undefined when unusable.
 */
export function normalizeRoute(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const provider = typeof raw.provider === 'string' ? raw.provider.trim() : ''
  const model = typeof raw.model === 'string' ? raw.model.trim() : ''
  if (provider === '' || model === '') return undefined
  // Omitted rather than set to undefined: a route without a note must stay
  // byte-identical to the shape this plugin has always written, so an existing
  // settings file is not rewritten just because it was read.
  const note = typeof raw.note === 'string' ? raw.note.trim().slice(0, MAX_NOTE_LENGTH) : ''
  return note === '' ? { provider, model } : { provider, model, note }
}

/**
 * Build the effective chain for one request.
 *
 * The requested route always leads, even when it is not in the configured chain:
 * a user who explicitly picked a model gets that model first, and the chain is
 * the safety net behind it rather than a replacement for the choice.
 * @param {{provider: string, model: string}} requested - the route the caller asked for.
 * @param {Array<{provider: string, model: string}>} chain - configured fallbacks, in order.
 * @param {{includeRequested?: boolean}} [options] - `includeRequested: false` drops the head.
 * @returns {Array<{provider: string, model: string}>} routes to try, deduplicated, head first.
 */
export function buildChain(requested, chain, options = {}) {
  const out = []
  const seen = new Set()
  const push = route => {
    if (!route) return
    const key = route.provider + '\u0000' + route.model
    if (seen.has(key)) return
    seen.add(key)
    out.push(route)
  }
  if (options.includeRequested !== false) push(normalizeRoute(requested))
  for (const raw of Array.isArray(chain) ? chain : []) push(normalizeRoute(raw))
  return out
}

/**
 * Pick the next route after `index`.
 * @param {Array<{provider: string, model: string}>} chain - the effective chain.
 * @param {number} index - the route that just failed.
 * @returns {{provider: string, model: string} | undefined} the next route, if any.
 */
export function nextRoute(chain, index) {
  if (!Array.isArray(chain)) return undefined
  const next = index + 1
  if (next < 0 || next >= chain.length) return undefined
  return chain[next]
}

/**
 * Read the failure code out of whatever the stream or adapter threw.
 * @param {unknown} error - a thrown value or a terminal finish reason.
 * @returns {string | undefined} the code, when one is present.
 */
export function codeOf(error) {
  if (error === null || typeof error !== 'object') return undefined
  const direct = error.code
  if (typeof direct === 'string' && direct !== '') return direct
  const failure = error.failure
  if (failure && typeof failure === 'object' && typeof failure.code === 'string' && failure.code !== '') {
    return failure.code
  }
  return undefined
}
