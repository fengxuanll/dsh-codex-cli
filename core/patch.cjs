// Generate an overlay, never write through to the running installation.
const fs = require('node:fs')
const path = require('node:path')

const files = ['src/agent.ts', 'src/index.ts', 'lib/index.js']
const controller = ['src/commands.ts', 'lib/index.js']

function patchAdmission(file, original) {
  const anchor = 'if (hasImage) {'
  if (!controller.includes(file) || original.split(anchor).length !== 2) throw Error(`Unexpected image admission in ${file}`)
  // Leave receipt validation and image decoding intact. The DSH model isn't the recipient.
  return original.replace(anchor, "if (hasImage && this.ctx.get('agentPresets')?.presetForSession(agent.session) !== 'codex-cli') {")
}

function patch(file, original) {
  if (!files.includes(file)) throw new Error(`Unsupported file: ${file}`)
  const js = file === 'lib/index.js'
  const ts = type => js ? '' : type
  let text = original.replaceAll('\r\n', '\n')
  if (text.includes('codexRouteVersion') || text.includes('codexStep(')) throw new Error(`Already patched: ${file}`)
  function replace(anchor, replacement) {
    if (text.split(anchor).length !== 2) throw new Error(`Unexpected ${file} layout at ${anchor}`)
    text = text.replace(anchor, () => replacement)
  }
  if (file !== 'src/agent.ts') {
    const cls = js ? 'var AgentLoop = class extends Service {' : 'export class AgentLoop extends Service {'
    replace(cls, cls + (js ? '\n\tcodexRouteVersion = 1;' : '\n  readonly codexRouteVersion = 1'))
  }
  if (file !== 'src/index.ts') {
    if (!js) replace('type PreparedStep =', "type PreparedStep =\n  | { kind: 'codex'; messages: UserMessage[] }")
    const args = js ? 'async preStep(target, position)' : 'async preStep(target: InboxTarget, position: { turn: number; step: number })'
    replace(args, args.slice(0, -1) + ', codex = false)')
    const claim = 'const claimed = this.inbox.claim(target, position.turn)' + (js ? ';' : '')
    replace(claim, claim + `
    if (codex) {
      // Keep archive admission and other pre-step vetoes, without assembling a DSH request.
      const decision = await this.dispatch.waterfall(
        'agent/pre-step', { messages: claimed, ...position, signal, modelSelection: { provider: 'codex-cli', model: 'codex-cli' } },
        () => Promise.resolve${ts('<PreStepDecision>')}({ kind: 'enter', messages: claimed }),
      )
      signal.throwIfAborted()
      if (decision.kind === 'reject') return decision
      return { kind: 'codex', messages: decision.messages.filter(message => message.source.kind !== 'runtime-context') }
    }`)
    const loop = js ? 'let target = "next-turn";\n\t\ttry {' : "let target: InboxTarget = 'next-turn'\n    try {"
    replace(loop, loop + `
      const selected = this.loopCtx.get('agentPresets')?.presetForSession(this.session)
      if (selected == null && this.session.header.agentPreset === 'codex-cli') throw new Error('Codex CLI preset unavailable')
      const codex = selected === 'codex-cli'`)
    const prepare = js ? 'this.preStep(target, {\n\t\t\t\t\tturn,\n\t\t\t\t\tstep\n\t\t\t\t})' : 'this.preStep(target, { turn, step })'
    replace(prepare, 'this.preStep(target, { turn, step }, codex)')
    replace('const stepEnd = await this.step(decision)', `const stepEnd = decision.kind === 'codex'
              ? await this.codexStep(decision.messages, turn, step, signal)
              : await this.step(decision)`)
    const step = js ? '\tasync step(decision)' : '  private async step(decision:'
    replace(step, `  ${ts('private ')}async codexStep(messages${ts(': UserMessage[]')}, turn${ts(': number')}, step${ts(': number')}, signal${ts(': AbortSignal')})${ts(': Promise<StepEndReason>')} {
    signal.throwIfAborted()
    for (const message of messages) this.session.append('user/message', message, { surfaceOp: 'append' })
    signal.throwIfAborted()
    const backend = this.loopCtx.get('codexBackend')
    if (!backend) throw new Error('Codex CLI backend unavailable')
    const text = await backend.run(this, messages, signal)
    signal.throwIfAborted()
    if (typeof text !== 'string' || !text.trim()) throw new Error('Codex CLI returned no text')
    const message = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'codex-cli', model: 'codex-cli' } })
    this.session.append('assistant/message', { turn, step, message, stream: [] }, { surfaceOp: 'append' })
    return { kind: 'completed' }
  }

` + step)
  }
  return original.includes('\r\n') ? text.replaceAll('\n', '\r\n') : text
}

module.exports = { patch, files, patchAdmission, controller }
if (require.main === module) {
  const [, , source, out] = process.argv
  if (!source || !out) throw new Error('Usage: node core/patch.cjs <dsh-agent-loop> <new-overlay-directory>')
  const pkg = JSON.parse(fs.readFileSync(path.join(source, 'package.json'), 'utf8'))
  const admission = pkg.name === '@deepseek-ai/dsh-api-session-controller'
  if ((!admission && pkg.name !== '@deepseek-ai/dsh-agent-loop') || pkg.version !== '0.3.0-rc.4') throw new Error('Expected DSH agent-loop or api-session-controller @0.3.0-rc.4')
  const targets = admission ? controller : files
  const overlay = targets.map(file => (admission ? patchAdmission : patch)(file, fs.readFileSync(path.join(source, file), 'utf8')))
  fs.mkdirSync(out)
  for (const dir of ['src', 'lib']) fs.mkdirSync(path.join(out, dir))
  targets.forEach((file, i) => fs.writeFileSync(path.join(out, file), overlay[i], { flag: 'wx' }))
}
