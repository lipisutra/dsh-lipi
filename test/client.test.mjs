import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

import { runMapCommand, runSliceCommand } from '../src/check-runner.js'
import { parseMapResult } from '../src/tools/map.js'
import { parseSliceResult } from '../src/tools/slice.js'
import { canRunFakeLipi, createFakeLipi } from './helpers.mjs'

const CLIENT = new URL('../client.js', import.meta.url)
const EXECUTION_SKIP = !canRunFakeLipi && 'на Windows .cmd не запускается spawnSync без shell'
const TARGET = 'docs/api.md#request'
const SLICE_JSON = JSON.stringify({
  schema: 1,
  target: { target: TARGET, kind: 'anchor', found: 'exact' },
  summary: { decisions: 3, code: 2, layers: 2, repos: 2 },
  incomplete: true,
  blocks: [
    { kind: 'obey', items: [
      { target: 'ADR-001', title: 'Request rule', covers: [
        { path: 'docs/api.md', line: 5, target: 'ADR-001' },
      ] },
      { repo: 'core', target: 'ADR-001', title: 'Request rule', covers: [
        { path: 'docs/api.md', line: 5, target: 'ADR-001', target_repo: 'core' },
      ] },
      { repo: 'core', target: 'ADR-002', title: 'Request format', covers: [
        { path: 'docs/api.md', line: 9, target: TARGET, target_repo: 'core' },
        { repo: 'core', path: 'docs/api.md', line: 17, target: 'ADR-002', target_repo: 'core' },
      ] },
    ] },
    { kind: 'code', items: [
      { path: 'src/request.js', line: 8 },
      { repo: 'core', path: 'src/request.js', line: 12 },
    ] },
  ],
})

// The map still reports unavailable sources when T4 is disabled.
const MAP_JSON = JSON.stringify({
  schema: 1,
  layers: ['api'],
  rows: [
    { repo: null, target: 'ADR-001', title: 'Request rule', kind: 'decision', code: { api: 1 }, tests: 0 },
    { repo: 'core', target: 'ADR-001', title: 'Request rule', kind: 'decision', code: { api: 2 }, tests: 1,
      test_counts: [{ repo: null, count: 0 }, { repo: 'core', count: 1 }] },
  ],
  signals: [],
  notes: [{ code: 'repos-incomplete', text: 'Unavailable: missing.' }],
  checks: { repos: [{ repo: 'missing', state: 'unavailable' }] },
  incomplete: true,
  reproducible: false,
})

/** Load the standalone client through its host slots, with synchronous rendering and no effects. */
function loadClient(execute) {
  const slots = new Map()
  let hooks
  let cursor
  const react = {
    Fragment: Symbol('Fragment'),
    createElement(type, props, ...children) {
      if (typeof type === 'function') return type({ ...props, children })
      if (props?.ref) props.ref.current = { getBoundingClientRect: () => ({ left: 10, top: 400, bottom: 428 }) }
      return { type, props, children }
    },
    useState(initial) {
      const state = hooks
      const index = cursor++
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial
      return [state[index], (value) => {
        state[index] = typeof value === 'function' ? value(state[index]) : value
      }]
    },
    useRef(initial) { return react.useState(() => ({ current: initial }))[0] },
    useEffect() {},
    useMemo(compute) { return compute() },
  }
  const modules = { react, 'react-dom': { createPortal: (tree) => tree } }
  runInNewContext(readFileSync(CLIENT, 'utf8'), {
    window: {
      innerWidth: 1000,
      innerHeight: 600,
      __ModuleLoader__: {
        load({ factory }) {
          factory((name) => modules[name]).apply({
            remote: { commands: { execute } },
            slots: {
              inject: (_name, register) => register(),
              register: (slot, component) => slots.set(slot.key ?? slot.id, { slot, component }),
            },
          })
        },
      },
    },
    document: { body: {} },
  }, { filename: CLIENT.pathname })
  return function mount(id, props) {
    const { slot, component } = slots.get(id)
    const injected = slot.inject?.(props.sessionId)
    const state = []
    return () => {
      hooks = state
      cursor = 0
      return component({ ...props, ...injected })
    }
  }
}

function elements(tree) {
  if (Array.isArray(tree)) return tree.flatMap(elements)
  if (tree === null || typeof tree !== 'object') return []
  return [tree, ...elements(tree.children)]
}

function textContent(tree) {
  if (Array.isArray(tree)) return tree.map(textContent).join('')
  if (tree && typeof tree === 'object') return textContent(tree.children)
  return typeof tree === 'string' || typeof tree === 'number' ? String(tree) : ''
}

function openPanel(t, stdout, command, handler) {
  const fake = createFakeLipi({ stdout })
  t.after(fake.remove)
  const cwd = mkdtempSync(join(tmpdir(), 'lipi-client-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  writeFileSync(join(cwd, 'lipi.json'), '{}')
  const mount = loadClient((sessionId, line) => {
    assert.equal(sessionId, 'session')
    if (line === '/lipi-lang') return { ok: true, value: { result: { text: '{"current":"en"}' } } }
    assert.ok(line.startsWith(command + ' '), line)
    const result = handler(line.slice(command.length + 1), {
      lipiPath: join(fake.dir, 'lipi'), wslDistro: 'Ubuntu',
    })
    assert.equal(result.kind, 'success', result.text)
    return { ok: true, value: { result } }
  })
  const render = mount('lipi-status', {
    sessionId: 'session', useSessions: (select) => select({ byId: { session: { cwd } } }),
  })
  elements(render()).find((node) => node.props?.['aria-haspopup'] === 'dialog').props.onClick()
  return {
    render,
    dialog: () => elements(render()).find((node) => node.props?.role === 'dialog'),
    click: (label) => elements(render())
      .find((node) => node.type === 'button' && textContent(node) === label).props.onClick(),
  }
}

function renderToolCard(id, text, openFile) {
  return loadClient()(id, {
    phase: 'result', block: { content: [{ type: 'text', text }] },
    useDisclosure: () => ({ expanded: true }),
    openFile,
  })()
}

test('виджет показывает владельцев и обе строки пути covers из /lipi-slice', { skip: EXECUTION_SKIP }, async (t) => {
  const { render, dialog, click } = openPanel(t, SLICE_JSON, '/lipi-slice', runSliceCommand)
  elements(render()).find((node) => node.props?.['aria-label'] === 'lipi slice target')
    .props.onChange({ target: { value: TARGET } })
  await click('Slice')

  assert.match(textContent(dialog()), /2 layers, 2 repositories/)
  const rows = elements(dialog()).filter((node) => node.props?.className === 'dsh-lipi-slice-item')
    .map(textContent).join('\n')
  assert.match(rows, /^ADR-001\b.*Request rule/m)
  assert.match(rows, /^core::ADR-001\b.*Request rule.*\bcovers\b.*docs\/api\.md:5\b.*core::ADR-001\b/m)
  assert.match(rows, /^core::ADR-002\b.*\bcovers\b.*docs\/api\.md:9\b.*core::docs\/api\.md#request.*(?:\b(?:line|строка)\s+17\b|core::docs\/api\.md:17\b)/m)
  assert.match(rows, /^core::src\/request\.js:12\b/m)
})

test('карточка среза сохраняет внешний путь и открывает только локальное место в коде', () => {
  const opened = []
  const { text } = parseSliceResult(SLICE_JSON, 0)
  const card = renderToolCard('lipi_slice', text, (path, options) => opened.push({ path, line: options?.line }))

  const rows = elements(card).filter((node) => node.props?.className === 'dsh-lipi-card-row').map(textContent)
  assert.ok(rows.includes('core::src/request.js:12'), rows.join('\n'))
  assert.match(textContent(card), /incomplete:/)
  for (const button of elements(card).filter((node) => node.type === 'button' && /src\/request\.js/.test(textContent(node)))) {
    button.props.onClick({})
  }
  assert.deepEqual(opened, [{ path: 'src/request.js', line: 8 }])
})

function assertIncompleteMap(tree) {
  const visibleRows = elements(tree).map(textContent)
  const output = textContent(tree)
  for (const target of ['ADR-001', 'core::ADR-001']) {
    assert.ok(visibleRows.some((row) => row.startsWith(`${target} — Request rule`)), output)
  }
  assert.match(output, /tests 1 \(core 1\)/)
  assert.match(output, /Unavailable: missing/)
  assert.match(output, /reproducible: false/)
  assert.ok(visibleRows.some((line) => /^(incomplete|неполно):/i.test(line)), output)
  assert.doesNotMatch(output, /T4/)
}

test('виджет карты сохраняет владельцев и недоступный источник при выключенном T4', { skip: EXECUTION_SKIP }, async (t) => {
  const { dialog, click } = openPanel(t, MAP_JSON, '/lipi-map', runMapCommand)
  await click('Map')
  assertIncompleteMap(dialog())
})

test('карточка карты сохраняет владельцев и неполноту при выключенном T4', () => {
  const { text } = parseMapResult(MAP_JSON, 0)
  assertIncompleteMap(renderToolCard('lipi_map', text))
})

test('пустая карта с T4 сохраняет причину неполноты в карточке', () => {
  const map = { ...JSON.parse(MAP_JSON), layers: [], rows: [],
    signals: [{ code: 'T4', level: 'error', repo: 'missing', message: 'missing is unavailable' }] }
  const { text } = parseMapResult(JSON.stringify(map), 0)
  const output = textContent(renderToolCard('lipi_map', text))
  assert.match(output, /incomplete:/)
  assert.match(output, /\[error T4\] missing is unavailable/)
})
