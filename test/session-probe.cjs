// Loaded only inside the disposable Web profile created by web.cjs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

exports.name = 'codex-session-probe'
exports.inject = ['codexBackend', 'sessionController', 'modelController', 'sessionQuery']
exports.apply = async ctx => {
  const cwd = process.env.DSH_HOME
  const record = path.join(cwd, 'probe-session.json')
  const resume = fs.existsSync(record)
  const { sessionId } = resume ? JSON.parse(fs.readFileSync(record, 'utf8'))
    : await ctx.sessionController.create({ cwd })
  const provider = 'codex-cli'
  const { groups } = await ctx.modelController.catalog()
  const models = groups.find(group => group.id === provider && group.name === 'Codex CLI')?.models
  assert(models, 'Codex missing from native selector')
  console.log('PROBE models', models.length)
  assert(models.length)
  const model = models[0].id
  if (!resume) await ctx.sessionController.selectModel({ sessionId, provider, model })
  const observed = await ctx.sessionQuery.observeSession(sessionId)
  try {
    assert.equal(observed.projections?.values.modelSelection?.next?.provider, provider)
  } finally { observed[Symbol.dispose]() }
  const { agent, error } = await ctx.sessionController.resolveAgent(sessionId)
  if (error) throw error
  assert.equal(agent.model.current().model, model)
  assert.equal(agent.model.current().provider, provider)
  if (!resume && process.env.CODEX_LIVE_TEST === '1') {
    await ctx.sessionController.prompt({ sessionId, requestId: crypto.randomUUID(), mode: 'queue',
      content: [{ type: 'text', text: 'Reply with only DSH_OK. Do not use any tools.' }] }, new AbortController().signal)
    await agent.whenIdle()
    const events = agent.session.snapshotEvents(0)
    const reply = events.find(e => e.type === 'assistant/message')
    if (!reply) throw Error('Missing Codex reply: ' + events.map(e => e.type).join(','))
    assert.equal(reply.data.message.source.provider, provider)
    assert.equal(reply.data.message.source.model, model)
    assert.equal(reply.data.message.content[0].text.trim(), 'DSH_OK')
  }
  if (resume) {
    const other = groups.find(p => p.id !== provider)
    if (other) {
      await ctx.sessionController.selectModel({ sessionId, provider: other.id, model: other.models[0].id })
      assert.equal(agent.model.current().provider, other.id)
      console.log('PROBE switched')
    }
  }
  if (!resume) fs.writeFileSync(record, JSON.stringify({ sessionId }), { flag: 'wx' })
  console.log(resume ? 'PROBE restored' : 'PROBE created')
}
