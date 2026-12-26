/**
 * Route selection by capability.
 *
 * A chain mixes models that are not interchangeable. Three differences matter
 * before dispatch, and getting any of them wrong silently degrades the answer
 * rather than failing loudly:
 *
 * - **Images**: a text-only model cannot see a picture. The host would flatten
 *   it to text, which loses the request's whole point.
 * - **Context**: a 128K model cannot hold a 400K conversation.
 * - **Tools**: a route that rejects tool declarations cannot run an agent step.
 *
 * @module capability
 */

/**
 * Whether one message block carries an image.
 *
 * DSH represents an image as `{type:'image', attachment:{...}}` — a reference to
 * a stored attachment the host resolves. Some shapes also carry the media inline,
 * so both are recognised.
 * @param {object} block - one content block.
 * @returns {boolean} true when this block is an image.
 */
function blockHasImage(block) {
  if (!block || typeof block !== 'object') return false
  return block.type === 'image'
}

/**
 * Whether the request contains an image anywhere.
 *
 * Scans both user messages and tool results: a screenshot returned by a tool is
 * still an image the model must be able to read.
 * @param {Array<object>} messages - request messages.
 * @returns {boolean} true when an image is present.
 */
export function requestHasImage(messages) {
  if (!Array.isArray(messages)) return false
  for (const message of messages) {
    const content = message?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (blockHasImage(block)) return true
      // A tool result may carry its own content array.
      if (block?.type === 'tool-result' && Array.isArray(block.content)) {
        for (const inner of block.content) if (blockHasImage(inner)) return true
      }
    }
  }
  return false
}

/**
 * Whether one code point is written with a wide (CJK) glyph.
 *
 * These cost roughly one token each, unlike Latin text at ~4 characters per
 * token. Counting them at the Latin rate underestimates a Chinese request by
 * about 4x, which lets a request that will not fit pass the gate and fail
 * upstream instead.
 * @param {number} code - one code point.
 * @returns {boolean} true for CJK ideographs, kana, hangul and fullwidth forms.
 */
function isWideCodePoint(code) {
  return (
    (code >= 0x3000 && code <= 0x303f) || // CJK punctuation
    (code >= 0x3040 && code <= 0x30ff) || // hiragana + katakana
    (code >= 0x3400 && code <= 0x4dbf) || // CJK extension A
    (code >= 0x4e00 && code <= 0x9fff) || // CJK unified ideographs
    (code >= 0xac00 && code <= 0xd7af) || // hangul syllables
    (code >= 0xf900 && code <= 0xfaff) || // CJK compatibility ideographs
    (code >= 0xff00 && code <= 0xffef) || // fullwidth forms
    (code >= 0x20000 && code <= 0x2fa1f) // CJK extensions B–F
  )
}

/**
 * Estimate the token count of one string.
 *
 * Wide glyphs count as one token each; everything else counts at the usual
 * ~4 characters per token. This is still an estimate — it is used to decide
 * whether a route is *plausibly* too small, and being slightly high is safer
 * than being low, because the alternative is a request that overflows upstream.
 * @param {string} text - the text to measure.
 * @returns {number} estimated tokens.
 */
export function estimateTextTokens(text) {
  if (typeof text !== 'string' || text === '') return 0
  let wide = 0
  let narrow = 0
  for (const char of text) {
    const code = char.codePointAt(0)
    if (isWideCodePoint(code)) wide += 1
    else narrow += 1
  }
  return wide + Math.ceil(narrow / 4)
}

/** Rough token estimate for one message, good enough to compare against a window. */
function estimateMessageTokens(message) {
  const content = message?.content
  if (typeof content === 'string') return estimateTextTokens(content)
  if (!Array.isArray(content)) return 0
  let total = 0
  for (const block of content) {
    if (typeof block?.text === 'string') total += estimateTextTokens(block.text)
    else if (typeof block?.content === 'string') total += estimateTextTokens(block.content)
    else if (Array.isArray(block?.content)) total += estimateMessageTokens({ content: block.content })
    else if (block?.type === 'image') total += 1000 // a picture is expensive; be conservative
    else total += 16
  }
  return total
}

/**
 * Estimate the request's input size in tokens.
 * @param {Array<object>} messages - request messages.
 * @param {Array<object>} [tools] - tool declarations.
 * @returns {number} estimated input tokens.
 */
export function estimateRequestTokens(messages, tools) {
  let total = 0
  for (const message of Array.isArray(messages) ? messages : []) total += estimateMessageTokens(message)
  // Tool schemas are part of the prompt on every turn.
  if (Array.isArray(tools) && tools.length > 0) total += estimateTextTokens(JSON.stringify(tools))
  return total
}

/**
 * Decide whether one route can serve a request.
 *
 * An unknown capability is treated as compatible: refusing a route because the
 * host did not report a window would silently shrink the chain to nothing. Only
 * a *known* incompatibility is a rejection.
 * @param {{inputModalities?: string[]}} info - resolved route metadata.
 * @param {{needsImage: boolean, inputTokens: number, needsTools: boolean, reservedOutputTokens?: number}} need
 * @returns {{ok: true} | {ok: false, reason: string}} the verdict.
 */
export function routeCanServe(info, need) {
  if (need.needsImage) {
    const modalities = info?.inputModalities
    if (Array.isArray(modalities) && !modalities.includes('image')) {
      return { ok: false, reason: '该路由不支持图片输入' }
    }
  }
  if (need.needsTools && info?.toolUpdate === null) {
    return { ok: false, reason: '该路由不支持工具声明' }
  }
  const window = info?.contextWindow
  if (typeof window === 'number' && window > 0 && need.inputTokens > 0) {
    const reserve = need.reservedOutputTokens ?? 0
    if (need.inputTokens + reserve > window) {
      return { ok: false, reason: `请求约需 ${need.inputTokens} tokens，超出该路由的 ${window} 上下文窗口` }
    }
  }
  return { ok: true }
}

/**
 * Build the requirement set for one request.
 * @param {{messages?: Array<object>, tools?: Array<object>, maxTokens?: number}} options - the request.
 * @returns {{needsImage: boolean, needsTools: boolean, inputTokens: number, reservedOutputTokens: number}}
 */
export function requirementsOf(options) {
  const messages = options?.messages
  return {
    needsImage: requestHasImage(messages),
    needsTools: Array.isArray(options?.tools) && options.tools.length > 0,
    inputTokens: estimateRequestTokens(messages, options?.tools),
    reservedOutputTokens: typeof options?.maxTokens === 'number' ? options.maxTokens : 0,
  }
}

/**
 * The reasoning levels this plugin offers, weakest first.
 *
 * The providers behind a chain declare up to seven levels (`off`/`minimal`/`low`/
 * `medium`/`high`/`xhigh`/`max`), but exposing all of them makes the menu long
 * without adding decisions worth making. Three levels cover the real choice:
 *
 * - `off`  — 关闭：the route stops thinking. Only a route that declares `off`
 *   accepts it; a route that declares no reasoning vocabulary rejects any
 *   explicit effort at the host, so it is filtered out by the capability gate.
 * - `high` — the provider's own default effort. Listed explicitly as well, so the
 *   menu still offers it after the user has picked `max`.
 * - `max`  — the deepest reasoning a route can do.
 *
 * `default` is NOT in this list. The host synthesizes a "provider default" entry
 * (`effort: undefined`) whenever `defaultEffort` is absent, which is exactly the
 * behaviour wanted here: pick "default" and the route decides for itself. Faking a
 * level named `default` would instead send a literal id no provider declares.
 */
const OFFERED_EFFORTS = Object.freeze(['off', 'high', 'max'])

/** Display names that should not use the host catalog's English spelling. */
const EFFORT_DISPLAY_NAMES = Object.freeze({ off: '关闭' })

/** Ordering used when sorting offered levels; unknown ids sort last. */
const EFFORT_ORDER = Object.freeze(['off', 'minimal', 'low', 'medium', 'high', 'max'])

/** @param {string} id - an effort id. @returns {number} its sort rank. */
function effortRank(id) {
  const index = EFFORT_ORDER.indexOf(id)
  return index === -1 ? EFFORT_ORDER.length : index
}

/**
 * Collect the reasoning vocabulary one chain should advertise.
 *
 * The chain is presented to the host as a single model, so it needs a single
 * effort list. Three rules shape the answer:
 *
 * - **Only the offered levels survive.** A provider's `minimal`/`low`/`medium`/
 *   `xhigh` are filtered out, so the menu shows `默认 / 关闭 / high / max`.
 * - **The union across routes, not the intersection.** The dispatcher validates a
 *   requested effort against this list BEFORE the walk runs, so an intersection
 *   would hide `max` when one route lacks it. The capability gate then routes the
 *   request to a route that actually declares the level.
 * - **`defaultEffort` is deliberately absent.** Leaving it out is what makes the
 *   host add its "provider default" entry; setting it would preselect that level
 *   and remove the entry.
 *
 * @param {Array<{efforts?: Array<{id: string, name?: string}>}>} infos
 *   - resolved route metadata, in chain order.
 * @returns {{efforts: Array<{id: string, name: string}>} | undefined}
 *   the chain vocabulary, or undefined when no route offers any of the levels.
 */
export function reasoningOf(infos) {
  const byId = new Map()
  let anyDeclared = false

  for (const info of infos) {
    const efforts = info?.efforts
    if (!Array.isArray(efforts) || efforts.length === 0) continue
    anyDeclared = true
    for (const effort of efforts) {
      if (typeof effort?.id !== 'string' || effort.id === '') continue
      if (!OFFERED_EFFORTS.includes(effort.id)) continue
      // First name wins: a later route's label for the same id must not override
      // the one already shown, so the menu does not change with route order.
      if (!byId.has(effort.id)) {
        byId.set(effort.id, {
          id: effort.id,
          name: EFFORT_DISPLAY_NAMES[effort.id]
            ?? (typeof effort.name === 'string' && effort.name !== '' ? effort.name : effort.id),
        })
      }
    }
  }

  if (!anyDeclared || byId.size === 0) return undefined

  const efforts = [...byId.values()].sort((left, right) => effortRank(left.id) - effortRank(right.id))
  return { efforts }
}

/**
 * Whether one route can serve a request at the reasoning effort being asked for.
 *
 * The host refuses an explicit effort before provider I/O when the exact model
 * reports no reasoning metadata (`dsh-llm`: `reasoning === undefined` throws
 * UNSUPPORTED_REASONING_EFFORT), and does no clamping or downgrading. A route
 * whose metadata was resolved but carries no vocabulary is therefore a real
 * mismatch for any explicit effort — dispatching would end the walk on a failure
 * another route could have served. `info === undefined` (metadata could not be
 * resolved at all) stays compatible so a probe failure does not shrink the chain;
 * the host's answer at dispatch still decides.
 *
 * @param {{efforts?: Array<{id: string}>} | undefined} info - resolved route metadata.
 * @param {string | undefined} requested - the effort the request carries.
 * @returns {{ok: true} | {ok: false, reason: string}} the verdict.
 */
export function routeSupportsEffort(info, requested) {
  if (typeof requested !== 'string' || requested === '') return { ok: true }
  if (info === undefined) return { ok: true }
  const efforts = info?.efforts
  if (!Array.isArray(efforts) || efforts.length === 0) {
    return { ok: false, reason: '该路由没有声明推理强度，任何显式档位都会被拒绝' }
  }
  if (efforts.some(effort => effort?.id === requested)) return { ok: true }
  return {
    ok: false,
    reason: '该路由不支持推理强度 "' + requested + '"',
  }
}
