// Loaded only inside the disposable Web profile created by web.cjs.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

exports.name = 'codex-session-probe'
exports.inject = ['codexBackend', 'sessionController', 'agentPresets', 'sessionQuery']
exports.apply = async ctx => {
  const cwd = process.env.DSH_HOME
  const record = path.join(cwd, 'probe-session.json')
  const resume = fs.existsSync(record)
  const { sessionId } = resume ? JSON.parse(fs.readFileSync(record, 'utf8'))
    : await ctx.sessionController.create({ cwd, agentPreset: 'codex-cli' })
  const observed = await ctx.sessionQuery.observeSession(sessionId)
  try {
    assert.equal(observed.projections?.values.agentPreset, 'codex-cli')
  } finally { observed[Symbol.dispose]() }
  const { agent, error } = await ctx.sessionController.resolveAgent(sessionId)
  if (error) throw error
  assert.equal(ctx.agentPresets.composedPreset(agent.ctx), 'codex-cli')
  const ordinary = await ctx.sessionController.create({ cwd })
  assert.notEqual(ordinary.agentPreset, 'codex-cli')
  if (!resume) fs.writeFileSync(record, JSON.stringify({ sessionId }), { flag: 'wx' })
  console.log(resume ? 'PROBE restored' : 'PROBE created')
}
