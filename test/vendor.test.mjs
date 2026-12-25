import assert from 'node:assert/strict'
import { readdir, readFile, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

import { gte, parseSemver } from '../src/semver.js'
import { findLipi, findPython, listEditions, queryDataDir, queryInstalledVersion } from '../scripts/vendor.mjs'

const packageRoot = resolve(fileURLToPath(new URL('..', import.meta.url)))
const referencesDir = join(packageRoot, 'skills', 'lipi', 'references')

/**
 * Проверить, что путь существует и является каталогом.
 * @param {string} path Проверяемый путь.
 * @returns {Promise<boolean>} Каталог существует.
 */
async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch {
    return false
  }
}

// Keep the exact spelling on case-insensitive filesystems too.
async function filesUnder(dir) {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true })
  return entries.filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name))).sort()
}

test('version.json — снимок установленного lipi с семвером', async () => {
  const text = await readFile(join(referencesDir, 'version.json'), 'utf8')
  let snapshot
  try {
    snapshot = JSON.parse(text)
  } catch (error) {
    assert.fail(`version.json не разбирается как JSON: ${error.message}`)
  }
  assert.equal(typeof snapshot.lipi, 'string', 'в version.json нет строки lipi')
  assert.notEqual(
    parseSemver(snapshot.lipi),
    null,
    `version.json: lipi «${snapshot.lipi}» — не семвер`,
  )
  assert.equal(typeof snapshot.min, 'string', 'в version.json нет строки min')
  assert.notEqual(parseSemver(snapshot.min), null, `version.json: min «${snapshot.min}» — не семвер`)
  const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
  assert.equal(snapshot.min, manifest.lipi.min)
  assert.ok(gte(snapshot.lipi, snapshot.min))
})

test('справочники сохраняют пути пакета и все адреса из SKILL.md', async () => {
  const files = new Set(await filesUnder(referencesDir))
  const editions = await listEditions(join(referencesDir, 'docs'))
  for (const language of ['en', 'ru']) {
    const edition = editions.find((item) => item.language === language)
    assert.ok(edition?.files.includes('slice-covers.md'), language)
  }
  const skill = await readFile(join(referencesDir, '..', 'SKILL.md'), 'utf8')
  const paths = [...skill.matchAll(/`references\/([^`]+)`/g)].map((match) => join(match[1]))
  for (const name of ['SETUP.md', 'docs/en/slice-covers.md', 'docs/ru/slice-covers.md']) {
    assert.ok(paths.includes(join(name)), name)
  }
  for (const path of paths) assert.ok(files.has(path), path)
})

test('в справочниках разрешаются локальные ссылки, якоря и изображения', async () => {
  const files = new Set(await filesUnder(referencesDir))
  const pages = new Map()
  for (const file of files) {
    if (!file.endsWith('.md')) continue
    const text = await readFile(join(referencesDir, file), 'utf8')
    // Ignore fenced examples, inline code and HTML comments in these pages.
    pages.set(file, text.replace(/^```[^\n]*\n[\s\S]*?^```[ \t]*$|<!--[^]*?-->|`[^`\n]*`/gm, ''))
  }
  const links = /\]\(([^\s)]+)|<(?:a|img)\b[^>]*?\b(?:href|src)=["']([^"']+)["']/gi
  for (const [file, text] of pages) {
    for (const [, md, html] of text.matchAll(links)) {
      const address = md ?? html
      if (/^(?:[a-z]+:|\/\/)/i.test(address)) continue
      const [path, anchor] = address.split('#')
      const target = path ? join(dirname(file), decodeURIComponent(path)) : file
      assert.ok(files.has(target), file + ' → ' + address)
      if (anchor) assert.ok(pages.get(target)?.includes('id="' + anchor + '"'), file + ' → ' + address)
    }
  }
})

test('копии справочников совпадают с установленным пакетом lipi', async (t) => {
  const bin = findLipi()
  if (bin === null) {
    t.skip('установленная команда lipi не найдена (PATH и LIPI_BIN) — сверка с пакетом пропущена')
    return
  }

  const { lipi } = JSON.parse(await readFile(join(referencesDir, 'version.json'), 'utf8'))
  const installed = queryInstalledVersion(bin)
  assert.ok(installed.version, installed.detail)
  if (installed.version !== lipi) {
    t.skip(`снимок lipi ${lipi}, установлена другая версия ${installed.version}`)
    return
  }
  const pythonResult = findPython(bin)
  if (pythonResult.python === null) {
    t.skip(`не удалось определить Python по shebang «${bin}» (${pythonResult.detail}) — сверка с пакетом пропущена`)
    return
  }

  const dataResult = queryDataDir(pythonResult.python)
  if (dataResult.path === null) {
    t.skip(`не удалось получить data-каталог Python «${pythonResult.python}» (${dataResult.detail}) — сверка с пакетом пропущена`)
    return
  }

  const shareDir = join(dataResult.path, 'share', 'lipi')
  if (!(await isDirectory(shareDir))) {
    t.skip(`установленный lipi «${bin}» не поставляет share/lipi (${shareDir}) — сверять не с чем, проверка пропущена`)
    return
  }

  const files = await filesUnder(shareDir)
  assert.deepEqual(await filesUnder(referencesDir), [...files, 'version.json'].sort())
  for (const file of files) {
    const installedFile = await readFile(join(shareDir, file))
    const copy = await readFile(join(referencesDir, file))
    assert.ok(copy.equals(installedFile), file + ' расходится с пакетом — запустите node scripts/vendor.mjs')
  }
})
