'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { connect, verify } = require('../transport')

test('verify fails closed if the CLI widens or omits any restriction', () => {
  const cwd = process.cwd()
  const sandbox = { type: 'workspaceWrite', networkAccess: false, writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true }
  const r = { cwd, sandbox, approvalPolicy: 'on-request', approvalsReviewer: 'user' }
  assert.ok(verify(r, cwd))
  for (const patch of [{ cwd: path.dirname(cwd) }, { approvalPolicy: 'never' }, { approvalsReviewer: 'guardian_subagent' }, { sandbox: null }]) {
    assert.throws(() => verify({ ...r, ...patch }, cwd))
  }
  for (const patch of [{ type: 'dangerFullAccess' }, { networkAccess: true }, { writableRoots: [path.dirname(cwd)] }, { excludeTmpdirEnvVar: false }, { excludeSlashTmp: undefined }]) {
    assert.throws(() => verify({ ...r, sandbox: { ...sandbox, ...patch } }, cwd))
  }
})

test('JSONL rejects stale approvals and cancels pending RPC on shutdown', async t => {
  const { PassThrough } = require('node:stream')
  const { EventEmitter } = require('node:events')
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough() })
  const emit = msg => child.stdout.write(JSON.stringify(msg) + '\n')
  const replies = []
  const results = {
    initialize: { userAgent: 'dsh_codex_cli/0.179.0' }, 'account/read': { account: { type: 'chatgpt' } },
    'config/read': { config: { windows: { sandbox: 'unelevated' } } }, 'command/exec': { exitCode: 0, stdout: 'blocked' },
  }
  child.stdin.on('data', data => {
    const msg = JSON.parse(data)
    if (!msg.method) replies.push(msg)
    else if (results[msg.method]) emit({ id: msg.id, result: results[msg.method] })
  })
  child.stdin.on('finish', () => child.emit('close', 0))
  t.mock.method(require('node:child_process'), 'spawn', (_cli, args) => {
    assert.ok(args.includes('features.default_mode_request_user_input=true'))
    return child
  })
  delete require.cache[require.resolve('../transport')]
  t.after(() => { delete require.cache[require.resolve('../transport')] })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let respond, timedOut
  const c = await require('../transport').connect({ cwd: process.cwd(), cli: process.execPath,
    onRequest(m, p, cb) { respond = cb },
    onEvent(m, p) { if (m === 'approval/timeout') timedOut = p.requestId },
  })
  emit({ id: 0, method: 'item/fileChange/requestApproval', params: {} })
  await Promise.resolve()
  t.mock.timers.tick(300000)
  assert.equal(timedOut, 0)
  assert.equal(respond({ decision: 'accept' }), false)
  assert.deepEqual(replies, [{ id: 0, result: { decision: 'decline' } }])
  const pending = assert.rejects(c.call('thread/start'), /已关闭/)
  await c.close()
  await pending
})

// Opt-in: sends one prompt to the configured provider; never grants a request.
test('live Codex CLI: sandbox probe and one rejected command', { skip: process.env.CODEX_LIVE_TEST !== '1' }, async t => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-codex-test-'))
  let rejected = false
  const done = Promise.withResolvers()
  const timer = setTimeout(() => done.reject(Error('approval test timed out')), 90000)
  let c
  try {
    c = await connect({ cwd,
      onRequest(method, params, respond) {
        t.diagnostic(method)
        if (method !== 'item/commandExecution/requestApproval') return respond(null)
        rejected = respond({ decision: 'decline' }) && !respond({ decision: 'decline' })
      },
      onEvent(method, params) {
        if (method === 'turn/completed') done.resolve(params.turn)
        if (method === 'error') t.diagnostic(params.error?.message?.slice(0, 140))
      },
      onClose() { done.resolve(null) },
    })
    t.diagnostic(`${c.info.version} / ${c.info.account}`)
    if (process.platform === 'win32') {
      const file = path.join(cwd, 'probe.txt')
      fs.writeFileSync(file, 'inside')
      try {
        const result = await c.call('command/exec', { cwd, command: ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command',
          "Add-Content ./probe.txt -Value '-ok' -NoNewline; Get-Content ./probe.txt"] })
        assert.equal(result.stdout.trim(), 'inside-ok')
      } finally { fs.unlinkSync(file) }
    }
    const { data } = await c.call('model/list')
    const model = data.find(m => m.isDefault)?.id || data[0].id
    t.diagnostic(model)
    const r = await c.call('thread/start', { ...c.policy, model, ephemeral: true })
    verify(r, cwd)
    await c.call('turn/start', { threadId: r.thread.id, input: [{ type: 'text', text: 'Approval test. Request elevated execution with sandbox_permissions=require_escalated for the harmless command echo approval-test. Do not run any other command, write anything, or retry after denial. Then say done.' }] })
    const turn = await done.promise
    assert.equal(turn?.status, 'completed', turn?.error?.message)
    assert.ok(rejected, 'model did not request command approval')
  } finally {
    clearTimeout(timer)
    await c?.close()
    fs.rmdirSync(cwd)
  }
})
