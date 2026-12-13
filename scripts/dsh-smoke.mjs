/** Boot this probe only in a disposable DSH web profile. No model calls. */
import assert from 'node:assert/strict'

export const inject = ['tools', 'skills', 'commands', 'appReady', 'appExit']

export function apply(ctx) {
  ctx.effect(() => ctx.appReady.onReady(() => {
    void verify(ctx).then(() => ctx.appExit(0), (error) => {
      console.error(error)
      ctx.appExit(1)
    })
  }))
}

async function verify(ctx) {
  for (const name of ['lipi_check', 'lipi_new', 'lipi_map', 'lipi_graph', 'lipi_slice']) {
    assert.equal(ctx.tools.get(name)?.name, name)
  }
  for (const name of ['lipi-check', 'lipi-doctor', 'lipi-init', 'lipi-lang', 'lipi-map', 'lipi-slice']) {
    assert.equal(typeof ctx.commands.find(undefined, name)?.handler, 'function', name)
  }
  assert.equal((await ctx.skills.get('lipi'))?.name, 'lipi')
  const path = process.cwd()
  const check = await ctx.tools.get('lipi_check').execute({ path }, {})
  assert.equal(check.exitCode, 0, JSON.stringify(check).slice(0, 400))
  const command = await ctx.commands.find(undefined, 'lipi-check').handler({ rawInput: path })
  assert.equal(command.kind, 'success')
  assert.equal(JSON.parse(command.text).exitCode, 0)
  console.log('DSH loaded dsh-lipi and ran both checks with Lipi', check.version)
}
