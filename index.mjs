import { createBackend } from './backend.js'

export const name = 'codex-cli'
export const inject = ['agents', 'agentLoop', 'agentPresets', 'typert', 'connection', 'webServer', 'workingDirectory', 'attachments', 'sessionQuery', 'sessionController']

const service = 'codexBackend'
const pkg = '@local/dsh-codex-cli'
const codec = { mode: 'src-json' }

function localOwner(ctx, peer) {
  if (peer?.principal.kind !== 'owner' || peer.interactions !== 'answer' || peer.signal.aborted) return false
  // Paired remote browsers can also be owners. Only accept peers created by
  // Desktop's private credential provider or a loopback-only Token browser.
  const provider = peer.ctx?.fiber?.parent?.fiber?.runtime?.name
  return provider === 'host-authentication-desktop' || (
    provider === 'host-authentication-token' && ctx.connection.allowsRemoteAuthorities === false &&
    ['127.0.0.1', '::1'].includes(ctx.webServer.host)
  )
}

export async function apply(ctx, config = {}) {
  if (ctx.agentLoop.codexRouteVersion !== 1) {
    ctx.logger.warn('Codex CLI: missing compatible DSH routing patch; preset disabled')
    return
  }
  if (config.cli !== undefined && (typeof config.cli !== 'string' || !config.cli.trim() || config.cli.includes('\0'))) {
    throw Error('Invalid Codex CLI executable')
  }
  const backend = createBackend(ctx, config)
  ctx.effect(() => () => backend.dispose())
  ctx.on('agent/disposed', ({ agent }) => backend.remove(agent))
  const bridge = {
    // Cordis traces this.ctx to the caller; the Gateway supplies invocation.
    [Symbol.for('cordis.tracker')]: { property: 'ctx', associate: service },
    ctx,
    run: backend.run,
    async rpc(sessionId, action, args) {
      if (!localOwner(ctx, this.ctx.invocation?.peer)) throw Error('Local owner UI required')
      if (typeof sessionId !== 'string' || !sessionId || typeof action !== 'string' || !action ||
          !args || typeof args !== 'object' || Array.isArray(args)) throw Error('Invalid Codex request')
      let agent = ctx.agents.get(sessionId)
      if (!agent) {
        const observation = await ctx.sessionQuery.observeSession(sessionId)
        try {
          if (observation.projections?.values.agentPreset !== name) throw Error('Not a Codex session')
        } finally { observation[Symbol.dispose]() }
        const result = await ctx.sessionController.resolveAgent(sessionId)
        if (result.error) throw result.error
        agent = result.agent
      }
      this.ctx.invocation.peer.signal.throwIfAborted()
      if (!agent || ctx.agentPresets.composedPreset(agent.ctx) !== name) throw Error('Not an active Codex session')
      return backend.action(agent, action, args)
    },
  }
  bridge.typertRemote = { service: bridge, serviceKey: service, namespace: service }
  ctx.provide(service, bridge)
  ctx.typert.register({
    package: pkg, face: 'host', schemas: [], model: { services: [], events: [], objects: [] },
    invocations: [{
      id: `${pkg}#${service}/rpc`, service, namespace: service, method: 'rpc', invocation: { kind: 'direct' },
      parameters: ['sessionId', 'action', 'args'].map(name => ({ name, wire: name, source: 'json', codec })), result: codec,
    }],
  })
  await ctx.effect(() => ctx.agentPresets.register({ id: name, name: 'Codex CLI', plugins: [] }))
}
