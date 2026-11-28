import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { createSliceTool, sliceArguments, parseSliceResult } from '../src/tools/slice.js'
import { parseSliceLine, runSliceCommand } from '../src/check-runner.js'
import { createFakeLipi, withFakePath, canRunFakeLipi } from './helpers.mjs'

const cfg = { lipiPath: '', wslDistro: 'Ubuntu', maxItems: 50, minLipi: '1.4.3' }
const search = {
  schema: 1, query: 'library::retention', total: 1,
  candidates: [{ repo: 'library', target: 'docs/storage.md#retention', title: 'Retention',
    excerpt: 'Keep a copy for 30 days.', file: '../library/docs/storage.md', line: 12 }],
  sources: [{ name: 'library', head: 'abc123', dirty: false }],
  suggestions: [{ command: 'lipi slice --search other::retention' }],
}

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'lipi-slice-upgrade-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  writeFileSync(join(root, 'lipi.json'), JSON.stringify({ docs: 'docs', workflow: null, enforce: false }))
  mkdirSync(join(root, 'docs'))
  writeFileSync(join(root, 'docs', 'api.md'), '# API\n\n## Retention <a id="record"></a>\n\nKeep a copy for 30 days.\n')
  mkdirSync(join(root, 'src'))
  for (const [file, role] of [['reader', 'consumes'], ['writer', 'produces'], ['unknown', '']]) {
    writeFileSync(join(root, 'src', `${file}.py`), `# @trace docs/api.md#record${role ? ' role=' + role : ''}\ndef ${file}():\n    pass\n`) // lipi: ignore-trace
  }
  return root
}

test('search arguments are exclusive and role filters work on targets and diffs', () => {
  assert.deepEqual(sliceArguments(undefined, { search: 'library::retention' }),
    ['slice', '--search', 'library::retention', '--format', 'json'])
  assert.deepEqual(sliceArguments('docs/api.md#record', { role: 'consumes' }).slice(-2), ['--role', 'consumes'])
  assert.deepEqual(sliceArguments(undefined, { staged: true, role: 'produces' }),
    ['slice', '--staged', '--format', 'json', '--role', 'produces'])
  for (const flags of [{ diff: 'HEAD' }, { staged: true }, { full: true }, { depth: 2 },
    { layer: ['src'] }, { only: ['code'] }, { role: 'consumes' }]) {
    assert.throws(() => sliceArguments(undefined, { search: 'copy', ...flags }), /--search/)
  }
  assert.throws(() => sliceArguments('target', { search: 'copy' }), /--search/)
  assert.throws(() => sliceArguments(undefined, { search: ' ' }), /фраза/)
  assert.throws(() => sliceArguments('target', { role: 'reads' }), /consumes/)
  assert.throws(() => parseSliceLine('/tmp --search --role consumes'), /требует значение/)
  assert.equal(parseSliceLine('"/tmp/my project" --search "keep a copy"').flags.search, 'keep a copy')
})

test('search preserves excerpts, source metadata, neighbor prefixes and hints', () => {
  const result = parseSliceResult(JSON.stringify(search), 0)
  assert.equal(result.error, undefined)
  assert.deepEqual(result.candidates, search.candidates)
  assert.deepEqual(result.sources, search.sources)
  assert.match(result.text, /library::docs\/storage.md#retention/)
  assert.match(result.text, /\.\.\/library\/docs\/storage.md:12/)
  assert.match(result.text, /Keep a copy for 30 days/)
  assert.match(result.text, /other::retention/)
  const empty = parseSliceResult(JSON.stringify({ schema: 1, query: 'absent', total: 0, candidates: [], error: 'not-found' }), 1)
  assert.equal(empty.error, undefined)
  assert.equal(empty.exitCode, 1)
  assert.equal(empty.total, 0)
  const unavailable = parseSliceResult(JSON.stringify({ ...search, total: 0, candidates: [], incomplete: true }), 0)
  assert.equal(unavailable.incomplete, true)
  assert.match(unavailable.text, /неполно/)
})

test('target misses keep suggested searches and source failure details', () => {
  const payload = { schema: 1, error: 'not-found', query: 'copy', candidates: [],
    search_command: 'lipi slice --search copy', reason: 'no-config', suggestions: search.suggestions }
  const result = parseSliceResult(JSON.stringify(payload), 1)
  assert.equal(result.search_command, payload.search_command)
  assert.equal(result.reason, 'no-config')
  assert.deepEqual(result.suggestions, search.suggestions)
})

test('slice text includes changed contracts and linked code roles', () => {
  const payload = { schema: 1, target: { target: '--diff HEAD', kind: 'diff' }, summary: {},
    blocks: [{ kind: 'code', items: [{ path: 'src/reader.py', line: 1,
      target_roles: [{ target: 'docs/api.md#record', roles: ['consumes'] }],
      matched_targets: ['docs/api.md#record'], side: 'before' }] }],
    checks: { diff: { sections: [{ target: 'docs/api.md#record', before: 'Keep 10 days.', after: 'Keep 30 days.' }] } },
    sources: search.sources }
  const result = parseSliceResult(JSON.stringify(payload), 0)
  assert.deepEqual(result.sources, search.sources)
  assert.match(result.text, /consumes/)
  assert.match(result.text, /\[before\]/)
  assert.match(result.text, /Keep 10 days/)
  assert.match(result.text, /Keep 30 days/)
})

test('tool and host command forward search without a target', { skip: !canRunFakeLipi }, async (t) => {
  const root = project(t)
  const fake = createFakeLipi({ stdout: JSON.stringify(search) })
  t.after(fake.remove)
  await withFakePath(fake.dir, async () => {
    const tool = createSliceTool({ get: () => undefined }, cfg)
    const result = await tool.execute({ path: root, search: 'library::retention' }, {})
    assert.equal(result.total, 1)
    assert.deepEqual(fake.arguments(), ['slice', '--search', 'library::retention', '--format', 'json'])
    const command = runSliceCommand(`"${root}" --search "library::retention"`, cfg)
    assert.equal(command.kind, 'success')
    assert.equal(JSON.parse(command.text).total, 1)
  })
})

test('host command reports an empty search and keeps target search hints', { skip: !canRunFakeLipi }, async (t) => {
  const root = project(t)
  const fake = createFakeLipi({ stdout: JSON.stringify({ schema: 1, query: 'missing', candidates: [], total: 0, error: 'not-found' }), exitCode: 1 })
  t.after(fake.remove)
  await withFakePath(fake.dir, () => {
    const result = runSliceCommand(`"${root}" --search missing`, cfg)
    assert.equal(result.kind, 'success')
    assert.equal(JSON.parse(result.text).total, 0)
    fake.setStdout(JSON.stringify({ schema: 1, error: 'not-found', query: 'missing', candidates: [], search_command: 'lipi slice --search missing' }))
    assert.match(runSliceCommand(`"${root}" missing`, cfg).text, /lipi slice --search missing/)
  })
})

const probe = spawnSync('lipi', ['--version'], { encoding: 'utf8' })
test('installed lipi searches text and selects readers while retaining unassigned code',
  { skip: probe.status !== 0 ? 'lipi is not installed' : false }, async (t) => {
    const root = project(t)
    const tool = createSliceTool({ get: () => undefined }, cfg)
    const found = await tool.execute({ path: root, search: 'keep a copy' }, {})
    assert.equal(found.error, undefined)
    assert.ok(found.candidates.some((item) => item.target === 'docs/api.md#record'))
    const result = await tool.execute({ path: root, target: 'docs/api.md#record', role: 'consumes' }, {})
    assert.equal(result.error, undefined)
    const paths = result.blocks.filter((block) => ['entry', 'code'].includes(block.kind)).flatMap((block) => block.items.map((item) => item.path))
    assert.ok(paths.includes('src/reader.py'), JSON.stringify(result))
    assert.ok(paths.includes('src/unknown.py'))
    assert.ok(!paths.includes('src/writer.py'))
    assert.match(result.text, /consumes/)
  })


test('installed lipi searches a neighbor and marks unavailable sources incomplete',
  { skip: probe.status !== 0 ? 'lipi is not installed' : false }, async (t) => {
    const root = project(t)
    const neighbor = project(t)
    writeFileSync(join(root, 'lipi.json'), JSON.stringify({ docs: 'docs', workflow: null,
      repos: { library: { path: relative(root, neighbor), read: ['docs'] },
        missing: { path: './missing', read: ['docs'] } } }))
    const tool = createSliceTool({ get: () => undefined }, cfg)
    const result = await tool.execute({ path: root, search: 'library::keep a copy' }, {})
    assert.equal(result.error, undefined)
    assert.ok(result.candidates.some((item) => item.repo === 'library'))
    assert.match(result.text, /library::docs\/api.md#record/)
    const unavailable = await tool.execute({ path: root, search: 'missing::keep a copy' }, {})
    assert.equal(unavailable.error, undefined)
    assert.equal(unavailable.incomplete, true)
    assert.match(unavailable.text, /неполно/)
  })
