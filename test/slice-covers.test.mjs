import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { runSliceCommand } from '../src/check-runner.js'
import { gte } from '../src/semver.js'
import { createSliceTool } from '../src/tools/slice.js'

const API = 'docs/api.md'
const TARGET = API + '#request'
const ADR = 'decisions/adr-003-rule.md#example'
const CFG = { lipiPath: '', wslDistro: 'Ubuntu' }
const MIN_LIPI = '1.6.0'
const probe = spawnSync('lipi', ['--version'], { encoding: 'utf8' })
const version = probe.stdout?.trim().split(/\s+/).at(-1)
const skip = probe.status !== 0 ? 'lipi is not installed'
  : !gte(version, MIN_LIPI) && `lipi ${MIN_LIPI} or newer is required (found ${version})`

function project(t) {
  const workspace = mkdtempSync(join(tmpdir(), 'lipi-slice-covers-'))
  t.after(() => rmSync(workspace, { recursive: true, force: true }))
  const client = join(workspace, 'client')
  const core = join(workspace, 'core')

  function write(root, path, content) {
    const file = join(root, path)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
  }

  function decision(root, number, status = 'accepted', refines) {
    const parent = refines ? `- Refines: [ADR-${refines}](adr-${refines}-rule.md)\n` : ''
    write(root, `decisions/adr-${number}-rule.md`,
      `# Request rule\n\n- Status: ${status}\n${parent}\n## Decision <a id="example"></a>\n\nThe rule applies.\n`)
  }

  for (const root of [client, core]) {
    write(root, 'lipi.json', JSON.stringify({
      docs: 'docs', workflow: null, decisions: 'decisions', codes: { A4: 'off', T3: 'warning' },
      ...(root === client ? { repos: { core: { path: '../core', read: ['docs', 'decisions'] } } } : {}),
    }))
    const git = spawnSync('git', ['init', '-q'], { cwd: root, encoding: 'utf8' })
    assert.equal(git.status, 0, git.stderr || git.error?.message)
  }

  const section = '# API\n\n## Request <a id="request"></a>\n\n'
  write(client, API, section + [
    '<!-- covers: ADR-001, core::ADR-001 -->', '',
    'Use this request format.', '',
    `<!-- covers: core::${TARGET} -->`,
    `<!-- covers: core::${ADR} -->`, '',
  ].join('\n'))
  write(core, API, section + '<!-- covers: ADR-002 -->\n')
  decision(client, '001')
  decision(core, '001')
  decision(core, '002')
  decision(core, '003')
  decision(core, '004', 'accepted', '003')
  decision(core, '005', 'rejected', '002')
  return client
}

function items(slice, kind) {
  return slice.blocks.filter((block) => block.kind === kind).flatMap((block) => block.items)
}

function step(line, target, target_repo, repo = null) {
  return { path: API, line, target, target_repo, repo }
}

test('installed lipi preserves repository owners and covers provenance in slice output', { skip }, async (t) => {
  const path = project(t)
  const tool = createSliceTool({ get: () => undefined }, CFG)
  const args = { path, target: TARGET }
  const result = await tool.execute(args, {})
  assert.equal(result.error, undefined, JSON.stringify(result))

  const command = runSliceCommand(`${JSON.stringify(path)} ${TARGET}`, CFG)
  assert.equal(command.kind, 'success', command.text)

  const direct = [step(5, 'ADR-001', 'core')]
  const indirect = [step(9, TARGET, 'core'), step(5, 'ADR-002', 'core', 'core')]
  const anchor = [step(10, ADR, 'core')]
  for (const slice of [result, JSON.parse(command.text)]) {
    const decisions = items(slice, 'obey')
    const actual = new Map(decisions.map(({ repo, target, covers, covers_decision }) =>
      [repo ? `${repo}::${target}` : target, { covers, covers_decision }]))
    assert.equal(decisions.length, 5)
    assert.deepEqual(actual, new Map([
      ['ADR-001', { covers: [step(5, 'ADR-001', null)], covers_decision: undefined }],
      ['core::ADR-001', { covers: direct, covers_decision: undefined }],
      ['core::ADR-002', { covers: indirect, covers_decision: undefined }],
      ['core::ADR-003', { covers: anchor, covers_decision: undefined }],
      ['core::ADR-004', { covers: anchor, covers_decision: 'ADR-003' }],
    ]))
    assert.deepEqual(items(slice, 'signals').filter(({ code }) => code === 'T3')
      .map(({ target, repo, target_repo, covers, covers_decision }) =>
        ({ target, repo, target_repo, covers, covers_decision })), [
      { target: 'ADR-005', repo: 'core', target_repo: 'core', covers: indirect, covers_decision: 'ADR-002' },
    ])
  }

  const [{ text }] = tool.output.render(args, result)
  const rows = text.split('\n').map((line) => line.trim())
  const local = rows.filter((line) => /^ADR-001\b/.test(line))
  assert.equal(local.length, 1, text)
  assert.match(local[0], /\bcovers\b.*docs\/api\.md:5\b.*(?<!:)\bADR-001\b/)
  assert.match(text, /^\s*core::ADR-001\b.*\bcovers\b.*docs\/api\.md:5\b.*core::ADR-001\b/m)
  assert.match(text, /^\s*core::ADR-002\b.*\bcovers\b.*docs\/api\.md:9\b.*core::docs\/api\.md#request.*(?:(?:строка|line)\s+5\b|core::docs\/api\.md:5\b)/m)
  assert.match(text, /^\s*core::ADR-003\b.*\bcovers\b.*docs\/api\.md:10\b.*core::decisions\/adr-003-rule\.md#example/m)
  assert.match(text, /^\s*core::ADR-004\b.*\bcovers\b.*core::decisions\/adr-003-rule\.md#example.*core::ADR-003\b/m)
  const signal = rows.find((line) => /\bT3\b/.test(line))
  assert.ok(signal, text)
  assert.match(signal, /\bcore::ADR-005\b.*\bcovers\b.*core::docs\/api\.md#request.*core::ADR-002\b/)
})
