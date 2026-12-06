// The composer route badge: does it show the right provider and model?
//
// The badge answers "which route actually served the last request", which the
// chain otherwise hides. It must stay silent for other models and in menu rows,
// and it must never break the composer when the settings API is unreachable.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CLIENT = path.join(HERE, '..', 'client.js')

/** A mini React that keeps hook state across renders. */
function miniReact() {
  const slots = []
  const effects = []
  let cursor = 0
  let rerender = null
  let dirty = false
  return {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity) }),
    memo: component => component,
    useState(initial) {
      const index = cursor++
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial
      const set = value => {
        const next = typeof value === 'function' ? value(slots[index]) : value
        if (Object.is(next, slots[index])) return
        slots[index] = next
        dirty = true
        rerender?.()
      }
      return [slots[index], set]
    },
    useEffect(effect) {
      effects.push(effect)
    },
    useCallback: fn => fn,
    useId: () => 'id',
    useRef: () => ({ current: [] }),
    __begin() {
      cursor = 0
      effects.length = 0
      dirty = false
    },
    __effects: () => effects.slice(),
    __setRerender: fn => {
      rerender = fn
    },
    __dirty: () => dirty,
  }
}

function flatten(node, out = []) {
  if (node === null || node === undefined || node === false) return out
  if (Array.isArray(node)) {
    for (const item of node) flatten(item, out)
    return out
  }
  if (typeof node !== 'object') return out
  out.push(node)
  for (const child of node.children ?? []) flatten(child, out)
  return out
}

const textOf = node => {
  if (typeof node === 'string') return node
  if (node === null || node === undefined || typeof node !== 'object') return ''
  if (Array.isArray(node)) return node.map(textOf).join('')
  return (node.children ?? []).map(textOf).join('')
}

/**
 * Load the artifact with a fetch stub inside its own vm realm.
 * @param {object|null} state - the `/state` payload, or null to fail every call.
 */
function loadWith(react, state) {
  const source = fs.readFileSync(CLIENT, 'utf8')
  let captured
  const sandbox = {
    window: { __ModuleLoader__: { load({ factory }) { captured = factory } } },
    document: undefined,
    console,
    fetch: async url => {
      if (state === null) throw new Error('network down')
      if (String(url).endsWith('/state')) {
        return { ok: true, json: async () => state, text: async () => '' }
      }
      return { ok: true, json: async () => ({}), text: async () => '' }
    },
    setInterval: () => 0,
    clearInterval: () => {},
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  return captured(name => {
    if (name === 'react') return react
    if (name === 'jsx-runtime') return { jsx: () => null, jsxs: () => null }
    throw new Error('unexpected require: ' + name)
  })
}

/** Mount the badge and return its rendered output after effects settle. */
async function renderBadge(ownerProps, state) {
  const react = miniReact()
  const plugin = loadWith(react, state)
  const registered = []
  plugin.apply({
    get: () => null,
    effect: () => () => {},
    slots: {
      inject: (slot, callback) => {
        callback()
        return () => {}
      },
      register: (options, component) => {
        registered.push({ options, component })
        return () => {}
      },
    },
  })
  const badge = registered.find(entry => entry.options.name === 'conversation.input.model.label')
  assert.ok(badge, 'the badge must register')

  let tree = null
  let renders = 0
  const render = () => {
    react.__begin()
    tree = badge.component(ownerProps)
    renders += 1
  }
  react.__setRerender(() => {
    if (react.__dirty()) render()
  })

  render()
  for (let pass = 0; pass < 6; pass += 1) {
    for (const effect of react.__effects()) effect()
    await new Promise(resolve => setTimeout(resolve, 5))
    if (renders === pass + 1) render()
  }
  return tree
}

/** The `/state` payload the badge reads. */
function stateFor(hit, catalog) {
  return {
    settings: { chains: [{ id: 'chain-1', name: '日常主力', enabled: true, routes: [] }] },
    catalog: catalog ?? [
      { id: 'wb-proxy', name: 'WB国内版', models: [] },
      { id: 'trae2api-hub', name: 'Trae国内版', models: [] },
    ],
    diagnostics: hit === undefined ? {} : { lastHit: { 'chain-1': hit } },
  }
}

const CHAIN_OWNER = {
  provider: { id: 'model-rotation', name: '模型轮换' },
  model: { id: 'chain-1', name: '日常主力' },
  placement: 'trigger',
  selected: true,
}

test('the badge shows the provider display name and model', async () => {
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'wb-proxy', model: 'deepseek-v4.1-flash', at: Date.now() }),
  )
  assert.equal(textOf(tree), 'WB国内版 · deepseek-v4.1-flash')
})

test('the badge resolves the provider id to its catalog name', async () => {
  // The raw id is not what the user sees elsewhere, so showing it would be
  // inconsistent with the settings card.
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'trae2api-hub', model: 'GLM-5.3', at: Date.now() }),
  )
  assert.match(textOf(tree), /Trae国内版/)
  assert.doesNotMatch(textOf(tree), /trae2api-hub/)
})

test('the badge falls back to the raw id when the catalog lacks the provider', async () => {
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'unknown-proxy', model: 'm1', at: Date.now() }, []),
  )
  assert.match(textOf(tree), /unknown-proxy/)
})

test('the badge stays hidden for a non-rotation model', async () => {
  // The host's own label is already correct for a plain model.
  const tree = await renderBadge(
    { ...CHAIN_OWNER, provider: { id: 'wb-proxy', name: 'WB国内版' } },
    stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
  )
  assert.equal(tree, null)
})

test('the badge stays hidden in menu rows and options', async () => {
  // Repeating the route on every menu entry would be noise.
  for (const placement of ['menu', 'option']) {
    const tree = await renderBadge(
      { ...CHAIN_OWNER, placement },
      stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
    )
    assert.equal(tree, null, placement + ' must not render the badge')
  }
})

test('the badge stays hidden when the chain is not selected', async () => {
  const tree = await renderBadge(
    { ...CHAIN_OWNER, selected: false },
    stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
  )
  assert.equal(tree, null)
})

test('the badge stays hidden before any request has been served', async () => {
  const tree = await renderBadge(CHAIN_OWNER, stateFor(undefined))
  assert.equal(tree, null)
})

test('a failing settings API does not break the badge', async () => {
  // The badge lives in the composer; an exception here would take the composer
  // down with it.
  const tree = await renderBadge(CHAIN_OWNER, null)
  assert.equal(tree, null)
})

test('the badge carries a tooltip naming the exact route', async () => {
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'wb-proxy', model: 'deepseek-v4.1-flash', at: Date.now() }),
  )
  assert.match(String(tree.props.title), /WB国内版/)
  assert.match(String(tree.props.title), /deepseek-v4\.1-flash/)
})
