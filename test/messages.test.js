/**
 * Chinese failure wording, and the local gateways' 503 "no account" responses.
 *
 * The code stays `SERVER` so failover and retry classification do not change;
 * only the message the user reads is replaced.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { describeFailure, formatFailure, gatewayHint } from '../src/messages.js'

const TRAE_503 = '503: {"message":"no CN account available","type":"server_error","code":503}'

test('the Trae gateway 503 is explained as an empty account pool', () => {
  const hint = gatewayHint('trae2api-hub', TRAE_503)
  assert.ok(hint, 'the gateway response must be recognised')
  assert.match(hint, /本地 Trae 网关/)
  assert.match(hint, /账号池/)
  assert.match(hint, /冷却/)
})

test('the WorkBuddy gateway 503 is named as the WorkBuddy gateway', () => {
  const hint = gatewayHint('wb-proxy', TRAE_503)
  assert.ok(hint)
  assert.match(hint, /本地 WorkBuddy 网关/)
  assert.doesNotMatch(hint, /Trae/)
})

test('the detailed no-usable-account message is recognised too', () => {
  const message =
    "503: {\"message\":\"no usable account for realm 'cn': every candidate is disabled, cooling down, expired, out of upstream quota or parked by a local limit；各账号：0854ade7 余额低于保留线\",\"type\":\"server_error\",\"code\":503}"
  const hint = gatewayHint('trae2api-hub', message)
  assert.ok(hint)
  assert.match(hint, /本地 Trae 网关/)
  assert.match(hint, /冷却/)
})

test('the balance-floor response is named instead of shown as a raw SERVER', () => {
  const message =
    '503: {"message":"reserve_credits_exhausted: Local balance floor exhausted","type":"reserve_credits_exhausted","code":"reserve_credits_exhausted"}'
  const hint = gatewayHint('wb-proxy', message)
  assert.ok(hint)
  assert.match(hint, /本地 WorkBuddy 网关/)
  assert.match(hint, /余额保护线/)
})

test('the WorkBuddy "no healthy account" response is recognised', () => {
  const message = '503: {"message":"no healthy account available in pool; check /status or retry later"}'
  const hint = gatewayHint('wb-proxy', message)
  assert.ok(hint)
  assert.match(hint, /账号池/)
})

test('an unrelated message is not turned into a gateway hint', () => {
  assert.equal(gatewayHint('trae2api-hub', '503: {"message":"something else entirely"}'), undefined)
  assert.equal(gatewayHint('trae2api-hub', ''), undefined)
  assert.equal(gatewayHint('trae2api-hub', undefined), undefined)
})

test('formatFailure translates known codes and keeps the raw detail', () => {
  assert.equal(formatFailure('RATE_LIMIT', undefined, 'p1'), '请求被限流')
  assert.match(formatFailure('TIMEOUT', 'upstream timed out', 'p1'), /请求超时：upstream timed out/)
  assert.match(formatFailure('TRANSPORT', undefined, 'p1'), /网络连接失败/)
})

test('formatFailure returns only the Chinese gateway explanation for the 503', () => {
  const text = formatFailure('SERVER', TRAE_503, 'trae2api-hub')
  assert.match(text, /本地 Trae 网关账号池暂无可用账号/)
  assert.match(text, /全部冷却中/)
  assert.doesNotMatch(text, /SERVER/)
  assert.doesNotMatch(text, /no CN account available/)
})

test('describeFailure is fully Chinese for known codes', () => {
  assert.equal(describeFailure('RATE_LIMIT', undefined, 'p1'), '请求被限流')
  assert.match(describeFailure('SERVER', TRAE_503, 'trae2api-hub'), /本地 Trae 网关账号池暂无可用账号/)
  assert.equal(describeFailure('SOMETHING_NEW', undefined, 'p1'), '未知错误（SOMETHING_NEW）')
})

test('an unknown code with a message keeps the raw detail', () => {
  assert.equal(describeFailure('SOMETHING_NEW', 'odd upstream detail', 'p1'), 'odd upstream detail')
  assert.equal(formatFailure('SOMETHING_NEW', 'odd upstream detail', 'p1'), 'odd upstream detail')
})

test('every host failure code the plugin may see has a Chinese label', async () => {
  const { FAILURE_LABELS } = await import('../src/messages.js')
  const hostCodes = [
    'ABORTED',
    'AUTH',
    'CONTEXT_WINDOW_EXCEEDED',
    'EMPTY_RESPONSE',
    'INVALID_PREPARED_CALL',
    'INVALID_REQUEST',
    'MALFORMED_RESPONSE',
    'MODEL_UNSUPPORTED',
    'NO_ADAPTER',
    'QUOTA',
    'RATE_LIMIT',
    'SERVER',
    'STREAM_CLOSED',
    'TIMEOUT',
    'TRANSPORT',
    'UNKNOWN',
    'UNKNOWN_MODEL',
    'UNSUPPORTED_CONTENT',
    'UNSUPPORTED_REASONING_EFFORT',
  ]
  for (const code of hostCodes) {
    const label = FAILURE_LABELS[code]
    assert.ok(typeof label === 'string' && label.length > 0, code + ' must have a label')
    assert.match(label, /[\u4e00-\u9fff]/, code + ' label must be Chinese')
  }
})
