/**
 * Chinese wording for failures the rotation chain shows to the user.
 *
 * The host keeps its own machine-readable codes (`SERVER`, `TRANSPORT`, ...)
 * and only renders `failure.message` for most of them. This module turns the
 * codes and the common local-gateway responses into messages a user can act on,
 * while leaving the code untouched so failover classification keeps working.
 *
 * @module messages
 */

/** Short Chinese labels for the failure codes this plugin can receive. */
const FAILURE_LABELS = Object.freeze({
  ABORTED: '已取消',
  ACCOUNT_QUOTA: '账号额度已用尽',
  ACCOUNT_SIGN_IN_REQUIRED: '需要重新登录账号',
  ACCOUNT_SIGNED_OUT: '账号已退出登录',
  ACCOUNT_TOKEN_INVALID: '账号登录状态无效',
  AUTH: '认证失败',
  CLIENT_UPGRADE_REQUIRED: '需要升级客户端',
  CONTENT_REFUSED: '请求被内容安全策略拒绝',
  CONTEXT_WINDOW_EXCEEDED: '上下文超出模型上限',
  DISCOVERY_FAILED: '模型发现失败',
  DISCOVERY_UNSUPPORTED: '不支持模型发现',
  EMPTY_RESPONSE: '模型没有返回内容',
  FILES_API: '文件接口错误',
  IMAGE_OFFLOAD_REQUIRED: '图片数量超出上限',
  INVALID_ADAPTER: '适配器无效',
  INVALID_CATALOG: '模型目录无效',
  INVALID_CONFIG: '配置无效',
  INVALID_CREDENTIAL: '凭据无效',
  INVALID_MODEL_CONTEXT: '模型上下文配置无效',
  INVALID_MODEL_INFO: '模型信息无效',
  INVALID_MODEL_MAX_TOKENS: '模型最大输出配置无效',
  INVALID_MODEL_REASONING: '模型推理配置无效',
  INVALID_PREPARED_CALL: '请求句柄失效',
  INVALID_REQUEST: '请求参数无效',
  INVALID_RESPONSE: '响应无效',
  MALFORMED_RESPONSE: '响应格式异常',
  MISSING_CREDENTIAL: '缺少凭据',
  MODEL_SWITCH_COMPACTION_FAILED: '切换模型时压缩失败',
  MODEL_UNSUPPORTED: '模型不支持该请求',
  NO_ADAPTER: '没有可用的渠道适配器',
  NO_CREDENTIAL_STORE: '没有凭据存储',
  NO_DISCOVERY: '没有可用的模型发现方式',
  PI_AI_ERROR: '模型接口错误',
  QUOTA: '额度已用尽',
  RATE_LIMIT: '请求被限流',
  REQUEST_EXTENSION: '请求扩展失败',
  REQUEST_HEADERS: '请求头错误',
  SERVER: '上游服务端错误',
  STREAM_CLOSED: '响应流提前中断',
  TIMEOUT: '请求超时',
  TRANSPORT: '网络连接失败',
  UNKNOWN: '未知错误',
  UNKNOWN_MODEL: '未知模型',
  UNSUPPORTED_CONTENT: '请求内容不受支持',
  UNSUPPORTED_OPTION: '不支持的选项',
  UNSUPPORTED_REASONING_EFFORT: '模型不支持所选推理强度',
})

/**
 * Pull the human-readable part out of a gateway response.
 *
 * The host adapters surface an upstream HTTP error as
 * `503: {"message":"no CN account available","type":"server_error","code":503}`.
 * Matching the whole string works, but decoding it first keeps the gateway
 * check independent of JSON escaping and whitespace.
 * @param {unknown} message - the raw failure message.
 * @returns {string} the decoded message, or an empty string.
 */
function decodeMessage(message) {
  if (typeof message !== 'string') return ''
  const text = message.trim()
  if (text === '') return ''
  const match = /^\d{3}:\s*(\{[\s\S]*\})$/.exec(text)
  if (match !== null) {
    try {
      const parsed = JSON.parse(match[1])
      if (typeof parsed?.message === 'string' && parsed.message.trim() !== '') return parsed.message.trim()
    } catch {
      // Not JSON after all; fall through to the raw text.
    }
  }
  return text
}

/** Pick the gateway name from the route provider. */
function gatewayName(provider) {
  const name = typeof provider === 'string' ? provider.toLowerCase() : ''
  if (name.startsWith('trae')) return '本地 Trae 网关'
  if (name.startsWith('wb')) return '本地 WorkBuddy 网关'
  return '本地网关'
}

/**
 * Recognise the local gateways' "no account in the pool" responses.
 *
 * These arrive as HTTP 503, which the host maps to the generic `SERVER` code.
 * The code must stay `SERVER`: it is retryable, so the chain still moves on to
 * the next route and the host still applies its own retry policy. Only the
 * message is replaced with the actual cause.
 * @param {string | undefined} provider - the route that failed.
 * @param {unknown} message - the raw failure message.
 * @returns {string | undefined} a Chinese explanation, or undefined when unknown.
 */
export function gatewayHint(provider, message) {
  const text = decodeMessage(message)
  if (text === '') return undefined
  const lower = text.toLowerCase()
  const name = gatewayName(provider)
  const poolEmpty = name + '账号池暂无可用账号（全部冷却中、已停用或额度耗尽）'

  if (lower.includes('no cn account available')) return poolEmpty
  if (lower.includes('no healthy account available')) return poolEmpty
  if (lower.includes('no usable account')) return poolEmpty
  if (lower.includes('reserve_credits_exhausted') || lower.includes('local balance floor exhausted')) {
    return name + '触发余额保护线（账号余额低于保留值，暂不派发）'
  }
  return undefined
}

/**
 * Short description for one route in the failure summary.
 *
 * Fully Chinese for every code the host defines; the machine-readable code is
 * still carried in `failure.code` and the request log, so the summary does not
 * need to repeat it. An unknown code has no label, so it falls back to the raw
 * detail and then to the code itself.
 * @param {string | undefined} code - the failure code.
 * @param {unknown} message - the raw failure message.
 * @param {string | undefined} provider - the route that failed.
 * @returns {string} a concise Chinese description.
 */
export function describeFailure(code, message, provider) {
  const hint = gatewayHint(provider, message)
  if (hint !== undefined) return hint
  const label = FAILURE_LABELS[code]
  if (label !== undefined) return label
  const raw = decodeMessage(message)
  if (raw !== '') return raw
  return code === undefined || code === '' ? '未知错误' : '未知错误（' + code + '）'
}

/**
 * Full message for a terminal failure shown in the conversation.
 *
 * Generic labels are followed by the upstream detail, because the detail is
 * often the only place the actual HTTP body or account state is named.
 * @param {string | undefined} code - the failure code.
 * @param {unknown} message - the raw failure message.
 * @param {string | undefined} provider - the route that failed.
 * @returns {string} a Chinese failure message.
 */
export function formatFailure(code, message, provider) {
  const hint = gatewayHint(provider, message)
  if (hint !== undefined) return hint
  const label = FAILURE_LABELS[code]
  const raw = decodeMessage(message)
  if (label !== undefined) return raw === '' ? label : label + '：' + raw
  if (raw !== '') return raw
  return code === undefined || code === '' ? '未知错误' : '未知错误（' + code + '）'
}

export { FAILURE_LABELS }
