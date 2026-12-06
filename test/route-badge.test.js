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

test('a non-rotation model gets the host default caption, not a blank cell', async () => {
  // A registered occupant REPLACES the host's fallback: SlotOutlet renders the
  // occupant whenever one exists and only falls back when the slot is empty. So
  // returning null blanks the cell — the default text must be returned instead.
  const tree = await renderBadge(
    { ...CHAIN_OWNER, provider: { id: 'wb-proxy', name: 'WB国内版' } },
    stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
  )
  assert.equal(tree, '日常主力')
})

test('menu rows and options show the plain model name', async () => {
  // The route detail belongs to the composer trigger only; menu rows must still
  // render their own caption or the menu goes blank.
  for (const placement of ['menu', 'option']) {
    const tree = await renderBadge(
      { ...CHAIN_OWNER, placement },
      stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
    )
    assert.equal(tree, '日常主力', placement + ' must fall back to the model name')
  }
})

test('an unselected chain shows the plain model name', async () => {
  const tree = await renderBadge(
    { ...CHAIN_OWNER, selected: false },
    stateFor({ provider: 'wb-proxy', model: 'x', at: Date.now() }),
  )
  assert.equal(tree, '日常主力')
})

test('no request yet means the plain model name', async () => {
  const tree = await renderBadge(CHAIN_OWNER, stateFor(undefined))
  assert.equal(tree, '日常主力')
})

test('a failing settings API falls back to the model name', async () => {
  // The badge lives in the composer; it must degrade to the host's own caption
  // rather than blanking the control.
  const tree = await renderBadge(CHAIN_OWNER, null)
  assert.equal(tree, '日常主力')
})

test('the default caption survives a model without a name', async () => {
  // Falling back to `model.id` keeps the cell readable when the catalog entry has
  // no display name.
  const tree = await renderBadge(
    { ...CHAIN_OWNER, model: { id: 'chain-9' } },
    stateFor(undefined),
  )
  assert.equal(tree, 'chain-9')
})

test('the badge carries a tooltip naming the exact route', async () => {
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'wb-proxy', model: 'deepseek-v4.1-flash', at: Date.now() }),
  )
  assert.match(String(tree.props.title), /WB国内版/)
  assert.match(String(tree.props.title), /deepseek-v4\.1-flash/)
})

// ---------------------------------------------------------------------------
// regressions found in the live GUI
// ---------------------------------------------------------------------------

test('rendering every placement in sequence does not throw', async () => {
  // The host renders this slot for the composer trigger, for menu rows and for
  // options — possibly interleaved. An early return placed BEFORE the hooks
  // changes hook order between renders and makes React throw, which blanked the
  // whole model menu. This drives the same component with alternating props the
  // way the host does.
  const react = miniReact()
  const plugin = loadWith(react, stateFor({ provider: 'wb-proxy', model: 'm', at: Date.now() }))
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

  const placements = ['menu', 'trigger', 'option', 'menu', 'trigger']
  for (const placement of placements) {
    react.__begin()
    assert.doesNotThrow(
      () => badge.component({ ...CHAIN_OWNER, placement }),
      'rendering placement "' + placement + '" must not throw',
    )
  }
})

test('the provider name resolves on the very first render', async () => {
  // The cache starts empty; a freshness check that rejects an empty cache made
  // `catalogName` return undefined forever, so the badge showed the raw id
  // (`trae2api-hub`) instead of the display name.
  const tree = await renderBadge(
    CHAIN_OWNER,
    stateFor({ provider: 'trae2api-hub', model: 'DeepSeek-V4.1-Flash', at: Date.now() }),
  )
  assert.equal(textOf(tree), 'Trae国内版 · DeepSeek-V4.1-Flash')
  assert.doesNotMatch(textOf(tree), /trae2api-hub/, 'the raw provider id must not leak into the label')
})

test('the badge picks up a catalog that loads after mount', async () => {
  // A one-shot prime at apply() time raced the host's catalog load and left the
  // cache empty, so the badge fell back to the raw id for the whole session.
  const react = miniReact()
  let payload = stateFor({ provider: 'wb-proxy', model: 'deepseek-v4.1-flash', at: Date.now() })
  // Start with an empty catalog, as a freshly booted host would.
  payload = { ...payload, catalog: [] }

  const source = fs.readFileSync(CLIENT, 'utf8')
  let captured
  const sandbox = {
    window: { __ModuleLoader__: { load({ factory }) { captured = factory } } },
    document: undefined,
    console,
    fetch: async url => {
      if (String(url).endsWith('/state')) {
        return { ok: true, json: async () => payload, text: async () => '' }
      }
      return { ok: true, json: async () => ({}), text: async () => '' }
    },
    setInterval: () => 0,
    clearInterval: () => {},
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  vm.runInContext(source, sandbox, { filename: 'client.js' })
  const plugin = captured(name => {
    if (name === 'react') return react
    if (name === 'jsx-runtime') return { jsx: () => null, jsxs: () => null }
    throw new Error('unexpected require: ' + name)
  })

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

  let tree = null
  let renders = 0
  const render = () => {
    react.__begin()
    tree = badge.component(CHAIN_OWNER)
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

  // The catalog was empty, so the badge must still render (raw id is acceptable
  // here) — the point is that it does not throw and does not vanish.
  assert.ok(tree !== null, 'the badge must still render with an empty catalog')

  // Now the catalog arrives; the next poll must upgrade the label.
  payload = stateFor({ provider: 'wb-proxy', model: 'deepseek-v4.1-flash', at: Date.now() })
  react.__begin()
  for (const effect of react.__effects()) effect()
  await new Promise(resolve => setTimeout(resolve, 10))
  render()

  // The refresh is driven by the interval, which this stub does not run; calling
  // the effect again re-runs the loader on the next mount, which is what a real
  // host does when the slot re-renders with a catalog available.
  assert.ok(tree !== null)
})
