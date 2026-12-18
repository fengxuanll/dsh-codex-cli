// Run under DSH's Node/Electron. Only this process sees the modified module.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { createRequire, registerHooks, stripTypeScriptTypes } = require('node:module')
const { patch, files, patchAdmission, controller } = require('./patch.cjs')
const dsh = createRequire(path.join(process.env.DSH_INSTALL_DIR, 'package.json'))
const entry = dsh.resolve('@deepseek-ai/dsh-agent-loop')
const root = path.dirname(path.dirname(entry))
const api = path.dirname(path.dirname(dsh.resolve('@deepseek-ai/dsh-api-session-controller')))
for (const file of controller) {
  const source = patchAdmission(file, fs.readFileSync(path.join(api, file), 'utf8'))
  assert.match(source, /hasImage && .*presetForSession\(agent.session\) !== 'codex-cli'/)
  assert.match(source, /attachments.admitPromptContent/)
  stripTypeScriptTypes(source, {mode:'transform'})
}
const { createUserMessage } = dsh('@deepseek-ai/dsh-llm')
const { validateSessionEventData } = dsh('@deepseek-ai/dsh-session')
for (const file of files.filter(f => f.endsWith('.ts'))) {
  stripTypeScriptTypes(patch(file, fs.readFileSync(path.join(root, file), 'utf8')), { mode: 'transform' })
}
const hooks = registerHooks({ load(url, context, next) {
  if (url !== pathToFileURL(entry).href) return next(url, context)
  const source = patch('lib/index.js', fs.readFileSync(entry, 'utf8'))
  return { shortCircuit: true, format: 'module', source: source + '\nexport { ReactLoopAgent, ReactLoopInbox, inboxProjectionDefinition }' }
} })
const { ReactLoopAgent, ReactLoopInbox, inboxProjectionDefinition: projection } = dsh(entry)
hooks.deregister()

const input = text => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
async function test() {
  let state = projection.init(), blocked = false, preset = 'codex-cli', modelCalls = 0
  const events = [], calls = []
  const services = {
    agentPresets: { presetForSession: () => preset },
    codexBackend: { async run(agent, messages, signal) {
      assert.equal(agent, driver)
      assert.equal(signal, driver.phase.abort.signal)
      const text = messages.map(m => m.content[0].text).join(',')
      calls.push(text)
      if (text === 'first') {
        driver.followup(input('queued'))
        driver.steer(input('steer'))
      }
      if (text === 'stop') driver.cancel({ kind: 'user' })
      if (text === 'fail') throw new Error('subprocess failed')
      return 'reply: ' + text
    } },
  }
  const dispatch = {
    emit() {}, async serial() {},
    async waterfall(name, payload, next) {
      assert.equal(name, 'agent/pre-step')
      if (blocked) return { kind: 'reject' }
      const result = await next()
      result.messages.push({ source: { kind: 'runtime-context' } })
      return result
    },
  }
  const session = { header: { agentPreset: 'standard' }, append(type, data, intent) {
    const event = { type, data, seq: events.length }
    validateSessionEventData(event, type)
    if (type.endsWith('/message')) assert.equal(intent.surfaceOp, 'append')
    state = projection.apply(state, event)
    events.push(event)
    return event
  } }
  const driver = Object.assign(Object.create(ReactLoopAgent.prototype), {
    session, dispatch, inbox: new ReactLoopInbox(() => state, session, dispatch),
    ctx: { on: () => () => {} }, lifetimeSignal: new AbortController().signal,
    loopCtx: { get: key => services[key], agents: { withInitiator: (_, fn) => fn() } },
    phase: { kind: 'idle', lastTurn: 0 }, model: { current() { modelCalls++ } },
  })
  async function send(text, kind) {
    driver.followup(input(text))
    await driver.whenIdle()
    assert.equal(driver.status, 'idle')
    assert.equal(events.at(-1).type, 'turn/end')
    assert.equal(events.at(-1).data.reason.kind, kind, JSON.stringify(events.at(-1)))
  }
  await send('first', 'completed')
  assert.deepEqual(calls, ['first', 'steer', 'queued'])
  const replies = () => events.filter(e => e.type === 'assistant/message')
  assert.deepEqual(replies().map(e => [e.data.turn, e.data.step, e.data.message.content[0].text]),
    [[1, 1, 'reply: first'], [1, 2, 'reply: steer'], [2, 1, 'reply: queued']])
  blocked = true
  await send('archived', 'blocked')
  blocked = false
  await send('stop', 'aborted')
  await send('fail', 'error')
  delete services.codexBackend
  await send('disabled', 'error')
  assert.match(events.at(-1).data.reason.error.message, /backend unavailable/)
  assert.equal(replies().length, 3)
  assert.deepEqual(calls, ['first', 'steer', 'queued', 'stop', 'fail'])
  assert.equal(modelCalls, 0)
  session.header.agentPreset = 'codex-cli'
  preset = null
  await send('missing preset', 'error')
  assert.match(events.at(-1).data.reason.error.message, /preset unavailable/)
  preset = 'standard'
  await send('native', 'error') // Deliberately no model; only native routing must require one.
  assert.equal(modelCalls, 1)
  console.log('PASS: patched DSH loop, real inbox/messages, queue, steer, archive gate, stop, failure, disabled, native routing')
}
test().catch(error => { console.error(error); process.exitCode = 1 })
