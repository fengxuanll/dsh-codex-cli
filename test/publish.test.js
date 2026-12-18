'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const cp = require('node:child_process')
const { promisify } = require('node:util')

test('publish: preview, stale HEAD, missing login, local bare push, PR arguments', async t => {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'codex publish '))
  const cwd = path.join(dir, 'working copy'), origin = path.join(dir, 'origin.git')
  fs.mkdirSync(cwd)
  const previous = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = dir
  const git = (...args) => cp.execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('init', '--bare', '-q', origin)
  git('init', '-q', '-b', 'feature/demo')
  git('config', 'user.name', 'Demo')
  git('config', 'user.email', 'demo@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('commit', '--allow-empty', '-qm', 'initial')
  git('remote', 'add', 'origin', origin)
  const calls = []
  let loggedIn = false
  const exec = promisify(cp.execFile)
  const wrapper = () => { throw Error('Expected promisified execFile') }
  wrapper[promisify.custom] = (file, args, opts) => {
    if (file !== 'gh') return exec(file, args, opts)
    calls.push(args)
    if (!loggedIn) throw Error('not authenticated')
    return { stdout: 'https://example.invalid/pull/1' }
  }
  const original = cp.execFile
  cp.execFile = wrapper
  t.after(() => { cp.execFile = original })
  const backend = require('../backend').createBackend({ workingDirectory: { get: () => cwd, host: () => undefined } })
  t.after(async () => {
    await backend.dispose()
    if (previous) process.env.LOCALAPPDATA = previous
    else delete process.env.LOCALAPPDATA
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const publish = preview => backend.action({ id: 'demo' }, 'pr', preview ? { confirm: true, preview } : {})
  const remoteHead = () => git('--git-dir', origin, 'for-each-ref', '--format=%(objectname)', 'refs/heads/feature/demo')
  const old = await publish()
  git('commit','--allow-empty','-qm','updated')
  await assert.rejects(publish(old), /重新预览/)
  assert.deepEqual(calls, [])
  await assert.rejects(publish(await publish()), /not authenticated/)
  assert.equal(remoteHead(), '')
  loggedIn = true
  const preview = await publish()
  assert.equal(await publish(preview), 'https://example.invalid/pull/1')
  assert.equal(remoteHead(), git('rev-parse','HEAD'))
  assert.deepEqual(calls, [['auth','status','--active'], ['auth','status','--active'], ['pr','create','--fill','--head=feature/demo']])
  await assert.rejects(publish(preview), /重新预览/)
})
