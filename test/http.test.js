/**
 * The settings API must refuse a body whose user-authored strings were decoded
 * through the wrong codepage, and the client must declare charset=utf-8.
 *
 * Incident: one save decoded its body through GBK; every chain name became
 * `????` and the store persisted the mojibake, blanking the model picker.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createHandler } from '../src/http.js'
import { SettingsStore } from '../src/config.js'

/** Minimal req/res pair collecting what the handler sends. */
function makeReqRes(method, body) {
  const chunks = Array.isArray(body) ? body : body === undefined ? [] : [Buffer.from(body, 'utf8')]
  let index = 0
  const req = {
    url: '/api/model-rotation/save',
    method,
    headers: { host: '127.0.0.1:51658', origin: 'http://127.0.0.1:51658' },
    on(event, listener) {
      if (event === 'data' && index < chunks.length) listener(chunks[index++])
      if (event === 'end') setImmediate(listener)
      return req
    },
  }
  let status
  let payload
  const res = {
    writeHead(code) {
      status = code
      return res
    },
    end(text) {
      payload = text
    },
  }
  return { req, res, statusOf: () => status, payloadOf: () => payload }
}

async function save(handler, store, body) {
  const { req, res, statusOf, payloadOf } = makeReqRes('POST', body)
  await handler(req, res)
  return { status: statusOf(), payload: payloadOf(), stored: store.read().settings }
}

test('a GBK-decoded body is refused instead of persisted', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-http-'))
  const store = new SettingsStore(path.join(dir, 'settings.json'))
  const handler = createHandler({ store, catalog: async () => [], logger: {} })

  // 免费模型 decoded through GBK arrives as four literal '?'.
  const result = await save(handler, store, JSON.stringify({ chains: [{ id: 'c1', name: '????', enabled: true, routes: [] }] }))
  assert.equal(result.status, 400, 'the mojibake body must be rejected')
  assert.match(result.payload, /乱码/)
  assert.equal(result.stored.chains.length, 0, 'nothing may be written')

  fs.rmSync(dir, { recursive: true, force: true })
})

test('a corrupt note is refused too', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-http-'))
  const store = new SettingsStore(path.join(dir, 'settings.json'))
  const handler = createHandler({ store, catalog: async () => [], logger: {} })

  const result = await save(handler, store, JSON.stringify({
    chains: [{ id: 'c1', name: 'ok', enabled: true, routes: [{ provider: 'p', model: 'm', note: '????' }] }],
  }))
  assert.equal(result.status, 400)
  assert.equal(result.stored.chains.length, 0)

  fs.rmSync(dir, { recursive: true, force: true })
})

test('a clean Chinese body still saves', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-http-'))
  const store = new SettingsStore(path.join(dir, 'settings.json'))
  const handler = createHandler({ store, catalog: async () => [], logger: {} })

  const result = await save(handler, store, JSON.stringify({
    chains: [{ id: 'c1', name: '免费模型', enabled: true, routes: [{ provider: 'p', model: 'm', note: '强推理' }] }],
  }))
  assert.equal(result.status, 200)
  assert.equal(result.stored.chains[0].name, '免费模型')
  assert.equal(result.stored.chains[0].routes[0].note, '强推理')

  fs.rmSync(dir, { recursive: true, force: true })
})

test('a single question mark inside ordinary text is allowed', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotation-http-'))
  const store = new SettingsStore(path.join(dir, 'settings.json'))
  const handler = createHandler({ store, catalog: async () => [], logger: {} })

  const result = await save(handler, store, JSON.stringify({
    chains: [{ id: 'c1', name: '这是备用吗', enabled: true, routes: [{ provider: 'p', model: 'm', note: '为什么?' }] }],
  }))
  assert.equal(result.status, 200, 'one ? is normal punctuation, not mojibake')
  assert.equal(result.stored.chains[0].routes[0].note, '为什么?')

  fs.rmSync(dir, { recursive: true, force: true })
})
