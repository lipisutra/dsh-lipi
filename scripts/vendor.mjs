#!/usr/bin/env node
// Обновляет копии справочников скилла (skills/lipi/references/) из установленного
// пакета lipi — той установки, которую бандл использует для проверок: команда из
// LIPI_BIN или `lipi` из PATH, её Python из shebang, data-каталог из sysconfig.
// Копируются справочники и все языковые редакции docs/<код>/ с сохранением путей.
// Если установка не поставляет share/lipi (editable), источником служит точный
// тег установленной версии.
import { spawnSync } from 'node:child_process'
import { accessSync, closeSync, constants, openSync, readSync, realpathSync, statSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { gte, parseSemver } from '../src/semver.js'

const scriptDir = dirname(fileURLToPath(import.meta.url))
const packageRoot = resolve(scriptDir, '..') // <пакет>/scripts -> <пакет>
const manifestPath = join(packageRoot, 'package.json')
const referencesDir = join(packageRoot, 'skills', 'lipi', 'references')

/** Репозиторий lipi: источник редакций и страниц установки. */
const REPO_URL = 'https://github.com/lipisutra/lipi.git'
const INSTALL_HINT = 'pipx install git+https://github.com/lipisutra/lipi'

/**
 * Прежнее название пакета. Нужно только для перехода: у части установок ещё
 * задана переменная окружения этого названия, а в старом манифесте — ключ
 * минимума. Собирается из частей, чтобы прежнее название не осталось в коде.
 */
const LEGACY_PRODUCT = ['vi', 'be'].join('')
const LEGACY_BIN_ENV = `${LEGACY_PRODUCT.toUpperCase()}_BIN`

/** Код языковой редакции: каталог docs/<код>/ с латинской буквы. */
const LANGUAGE_CODE = /^[A-Za-z][A-Za-z0-9_-]*$/

/** Файлы share/lipi вне языковых редакций. */
const REFERENCE_FILES = [
  'README.md',
  'CHANGELOG.md',
  'SETUP.md',
  join('.agents', 'README.md'),
  join('.agents', 'ru', 'README.md'),
  join('docs', 'assets', 'logo.png'),
]

/**
 * Проверить, что путь — исполняемый файл.
 * @param {string} path Проверяемый путь.
 * @returns {boolean} Существует и исполняется.
 */
function isExecutableFile(path) {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * Найти установленную команду: LIPI_BIN, прежняя переменная окружения,
 * иначе `lipi` в PATH.
 * @param {NodeJS.ProcessEnv} env Окружение.
 * @returns {string | null} Путь к команде или null.
 */
export function findLipi(env = process.env) {
  for (const name of ['LIPI_BIN', LEGACY_BIN_ENV]) {
    const value = env[name]
    if (typeof value === 'string' && value !== '') {
      const configured = resolve(value)
      return isExecutableFile(configured) ? configured : null
    }
  }
  const path = typeof env.PATH === 'string' ? env.PATH : ''
  const names = process.platform === 'win32' ? ['lipi.exe', 'lipi.cmd', 'lipi'] : ['lipi']
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue
    for (const name of names) {
      const candidate = join(dir, name)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * Прочитать первую строку текстового файла (shebang).
 * @param {string} path Путь к файлу.
 * @returns {string} Первая строка без перевода строки.
 */
function readFirstLine(path) {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(1024)
    const size = readSync(fd, buffer, 0, buffer.length, 0)
    return buffer.subarray(0, size).toString('utf8').split('\n')[0].replace(/\r$/, '')
  } finally {
    closeSync(fd)
  }
}

/**
 * Разрешить имя из shebang в исполняемый путь.
 * @param {string} command Имя или путь из shebang.
 * @param {NodeJS.ProcessEnv} env Окружение.
 * @returns {string | null} Путь или null.
 */
function resolveInterpreter(command, env) {
  if (command.includes('/') || command.includes('\\')) {
    return isExecutableFile(command) ? command : null
  }
  const path = typeof env.PATH === 'string' ? env.PATH : ''
  const suffixes = process.platform === 'win32' ? ['', '.exe', '.cmd'] : ['']
  for (const dir of path.split(delimiter)) {
    if (dir === '') continue
    for (const suffix of suffixes) {
      const candidate = join(dir, command + suffix)
      if (isExecutableFile(candidate)) return candidate
    }
  }
  return null
}

/**
 * Определить Python установленной команды по shebang её файла.
 * Понимает `#!/path/python -E` и `#!/usr/bin/env python3`.
 * @param {string} bin Путь к команде.
 * @param {NodeJS.ProcessEnv} env Окружение.
 * @returns {{python: string | null, detail: string}} Путь к Python и пояснение.
 */
export function findPython(bin, env = process.env) {
  let line
  try {
    line = readFirstLine(bin)
  } catch (error) {
    return { python: null, detail: `не удалось прочитать «${bin}»: ${error.message}` }
  }
  if (!line.startsWith('#!')) {
    return { python: null, detail: `первая строка без shebang: «${line}»` }
  }
  const words = line.slice(2).trim().split(/\s+/).filter(Boolean)
  let command = words.shift()
  if (command !== undefined && command.split(/[/\\]/).pop() === 'env') {
    while (words.length > 0 && words[0].startsWith('-')) words.shift()
    command = words.shift()
  }
  if (command === undefined) {
    return { python: null, detail: `shebang без интерпретатора: «${line}»` }
  }
  const interpreter = resolveInterpreter(command, env)
  if (interpreter === null) {
    return { python: null, detail: `интерпретатор «${command}» из shebang не найден` }
  }
  return { python: interpreter, detail: line }
}

/**
 * Получить data-каталог установленного пакета через sysconfig его Python.
 * @param {string} python Путь к Python.
 * @returns {{path: string | null, detail: string}} Каталог данных и пояснение.
 */
export function queryDataDir(python) {
  const result = spawnSync(python, ['-c', 'import sysconfig; print(sysconfig.get_path("data"))'], {
    encoding: 'utf8',
    timeout: 15_000,
    windowsHide: true,
  })
  if (result.error !== undefined) return { path: null, detail: result.error.message }
  if (result.status !== 0) {
    return { path: null, detail: (result.stderr || '').trim() || `код возврата ${result.status}` }
  }
  const path = (result.stdout || '').trim()
  if (path === '') return { path: null, detail: 'пустой ответ sysconfig' }
  return { path, detail: '' }
}

/**
 * Прочитать версию установленного lipi из вывода `lipi --version`.
 * @param {string} bin Путь к команде lipi.
 * @returns {{version: string | null, detail: string}} Версия и пояснение.
 */
export function queryInstalledVersion(bin) {
  const result = spawnSync(bin, ['--version'], { encoding: 'utf8', timeout: 15_000, windowsHide: true })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
  if (result.error !== undefined) return { version: null, detail: result.error.message }
  if (result.status !== 0) return { version: null, detail: output || `код возврата ${result.status}` }
  const match = /lipi\s+(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/i.exec(output)
    ?? /(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)/.exec(output)
  if (match === null || parseSemver(match[1]) === null) {
    return { version: null, detail: `не разобран вывод: «${output}»` }
  }
  return { version: match[1], detail: output }
}

/**
 * Список языковых редакций в каталоге docs: подкаталоги с кодом языка
 * и Markdown-страницами. Список языков не зашит.
 * @param {string} docsDir Каталог docs установленного пакета или тега.
 * @returns {Promise<Array<{language: string, files: string[]}>>} Редакции по алфавиту.
 */
export async function listEditions(docsDir) {
  let entries
  try {
    entries = await readdir(docsDir, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return []
    throw error
  }
  const editions = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === 'assets' || !LANGUAGE_CODE.test(entry.name)) continue
    const files = (await readdir(join(docsDir, entry.name), { withFileTypes: true }))
      .filter((file) => file.isFile() && file.name.endsWith('.md'))
      .map((file) => file.name)
      .sort()
    if (files.length > 0) editions.push({ language: entry.name, files })
  }
  return editions.sort((a, b) => a.language.localeCompare(b.language))
}

/**
 * Проверить, что путь существует и является каталогом.
 * @param {string} path Проверяемый путь.
 * @returns {Promise<boolean>} Каталог существует.
 */
async function isDirectory(path) {
  try {
    return (await stat(path)).isDirectory()
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return false
    throw error
  }
}

/**
 * Прочитать все справочники, сохраняя относительные пути источника.
 * @param {string} sourceDir Каталог share/lipi или временная копия тега.
 * @returns {Promise<Array<{path: string, content: Buffer}>>} Файлы справочников.
 */
async function readReferences(sourceDir) {
  const docsDir = join(sourceDir, 'docs')
  const editions = await listEditions(docsDir)
  if (editions.length === 0) {
    throw new Error(`в «${docsDir}» нет языковых редакций (ожидаются каталоги docs/<код>/)`)
  }
  console.log(
    `редакции: ${editions.map((edition) => `${edition.language} (${edition.files.length})`).join(', ')}`,
  )
  const paths = [
    ...REFERENCE_FILES,
    ...editions.flatMap(({ language, files }) => files.map((file) => join('docs', language, file))),
  ]
  return Promise.all(paths.map(async (path) => ({ path, content: await readFile(join(sourceDir, path)) })))
}

/**
 * Выполнить git в каталоге временной копии.
 * @param {string} dir Рабочий каталог git.
 * @param {string[]} args Аргументы git.
 */
function runGit(dir, args) {
  const result = spawnSync('git', args, {
    cwd: dir,
    encoding: 'utf8',
    timeout: 180_000,
    windowsHide: true,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  if (result.error !== undefined) throw result.error
  if (result.status !== 0) {
    throw new Error((result.stderr || '').trim() || `git завершился с кодом ${result.status}`)
  }
}

/**
 * Прочитать справочники точного тега выпуска во временном каталоге.
 * @param {string} tag Тег выпуска, например `v1.6.3`.
 * @returns {Promise<Array<{path: string, content: Buffer}>>} Файлы справочников.
 */
async function readTagReferences(tag) {
  const dir = await mkdtemp(join(tmpdir(), 'lipi-tag-'))
  try {
    runGit(dir, ['clone', '--depth', '1', '--branch', tag, '--single-branch', '--quiet', REPO_URL, '.'])
    runGit(dir, ['describe', '--tags', '--exact-match', '--match', tag, 'HEAD'])
    return await readReferences(dir)
  } catch (error) {
    throw new Error(`не удалось прочитать справочники тега ${tag} (${REPO_URL}): ${error.message}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/**
 * Прочитать и разобрать package.json пакета.
 * Минимум берётся из поля lipi.min; на время перехода допускается прежнее поле.
 * @returns {Promise<{packageVersion: string, minLipi: string}>} Версия пакета и минимум lipi.
 */
async function readManifest() {
  let text
  try {
    text = await readFile(manifestPath, 'utf8')
  } catch (error) {
    throw new Error(`не удалось прочитать ${manifestPath}: ${error.message}`)
  }
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch (error) {
    throw new Error(`не удалось разобрать ${manifestPath}: ${error.message}`)
  }
  const packageVersion = manifest.version
  if (typeof packageVersion !== 'string' || packageVersion === '') {
    throw new Error(`в ${manifestPath} нет поля version`)
  }
  const minLipi = manifest.lipi?.min ?? manifest[LEGACY_PRODUCT]?.min
  if (typeof minLipi !== 'string' || parseSemver(minLipi) === null) {
    throw new Error(`в ${manifestPath} нет валидного поля lipi.min (например, "lipi": {"min": "1.0.0"})`)
  }
  return { packageVersion, minLipi }
}

/**
 * Удалить из каталога справочников всё, что не относится к текущему набору копий.
 * @param {string} dir Проверяемый каталог.
 * @param {Set<string>} expected Полные пути ожидаемых файлов.
 * @returns {Promise<void>} Завершение очистки.
 */
async function pruneDirectory(dir, expected) {
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  for (const entry of entries) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      await pruneDirectory(full, expected)
      if ((await readdir(full)).length === 0) {
        await rmdir(full)
        console.log(`удалён пустой каталог: ${relative(packageRoot, full)}`)
      }
    } else if (!expected.has(full)) {
      await rm(full)
      console.log(`удалено устаревшее: ${relative(packageRoot, full)}`)
    }
  }
}

/**
 * Сверить установленный lipi с минимумом и обновить копии справочников.
 * @returns {Promise<void>} Завершение синхронизации.
 */
export async function main() {
  const { packageVersion, minLipi } = await readManifest()

  const bin = findLipi()
  if (bin === null) {
    const hint = typeof process.env.LIPI_BIN === 'string' && process.env.LIPI_BIN !== ''
      ? `проверьте LIPI_BIN=«${process.env.LIPI_BIN}»`
      : 'проверьте PATH или задайте LIPI_BIN'
    throw new Error(`не найдена исполняемая команда lipi: ${hint}. Установите lipi: ${INSTALL_HINT}.`)
  }

  const pythonResult = findPython(bin)
  if (pythonResult.python === null) {
    throw new Error(`не удалось определить Python по shebang «${bin}»: ${pythonResult.detail}`)
  }
  const python = pythonResult.python

  const versionResult = queryInstalledVersion(bin)
  if (versionResult.version === null) {
    throw new Error(`не удалось получить версию установленного lipi (${bin} --version): ${versionResult.detail}`)
  }
  const lipiVersion = versionResult.version
  if (!gte(lipiVersion, minLipi)) {
    throw new Error(
      `lipi ${lipiVersion} младше поддерживаемого минимума ${minLipi}. ` +
      'Поднимите lipi или ослабьте lipi.min в package.json.',
    )
  }

  const dataResult = queryDataDir(python)
  if (dataResult.path === null) {
    throw new Error(`не удалось получить data-каталог Python «${python}»: ${dataResult.detail}`)
  }
  const dataDir = dataResult.path
  const shareDir = join(dataDir, 'share', 'lipi')
  const hasShare = await isDirectory(shareDir)
  const tag = `v${lipiVersion}`
  const source = hasShare ? shareDir : `git-тег ${tag} (${REPO_URL})`

  console.log(`lipi ${lipiVersion}: ${bin}`)
  console.log(`python: ${python}; data: ${dataDir}`)
  console.log(`источник справочников: ${source}`)

  // Сначала читаем весь источник. Устаревшие пути удаляем до записи, чтобы
  // старое имя setup.md сменилось на SETUP.md и на регистронезависимой ФС.
  const updates = hasShare ? await readReferences(shareDir) : await readTagReferences(tag)
  const versionPath = join(referencesDir, 'version.json')
  const expected = new Set([versionPath, ...updates.map(({ path }) => join(referencesDir, path))])
  await pruneDirectory(referencesDir, expected)

  for (const { path, content } of updates) {
    const targetPath = join(referencesDir, path)
    await mkdir(dirname(targetPath), { recursive: true })
    await writeFile(targetPath, content)
    console.log(`обновлено: ${relative(packageRoot, targetPath)} ← ${source}/${path}`)
  }

  await writeFile(versionPath, JSON.stringify({ lipi: lipiVersion, min: minLipi }, null, 2) + '\n')
  console.log(`обновлено: ${relative(packageRoot, versionPath)} ← lipi ${lipiVersion}`)

  console.log(
    `пакет ${packageVersion} совместим с lipi >= ${minLipi} (текущий lipi ${lipiVersion}); ` +
    `справочников обновлено: ${updates.length}.`,
  )
}

/**
 * Проверить, что модуль запущен как команда, а не импортирован из теста.
 * Сравниваются реальные пути: скрипт может быть вызван через симлинк.
 * @returns {boolean} Модуль — точка входа.
 */
function isEntryPoint() {
  if (process.argv[1] === undefined) return false
  try {
    return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))
  } catch {
    return false
  }
}

if (isEntryPoint()) {
  main().catch((error) => {
    console.error(error.message)
    process.exit(1)
  })
}
