import { createBackend } from './backend.js'
import { register } from './provider.js'

export const name = 'codex-cli'
export const inject = ['agents', 'llm', 'typert', 'connection', 'webServer', 'workingDirectory', 'attachments', 'sessionQuery', 'sessionController', 'approval', 'userQuestions']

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
  if (config.cli !== undefined && (typeof config.cli !== 'string' || !config.cli.trim() || config.cli.includes('\0'))) {
    throw Error('Invalid Codex CLI executable')
  }
  const backend = createBackend(ctx, config)
  ctx.effect(() => () => backend.dispose())
  ctx.on('agent/disposed', ({ agent }) => backend.remove(agent))
  const modelVisibility = register(ctx, backend, config.cli, backend.dir)
  const bridge = {
    // Cordis traces this.ctx to the caller; the Gateway supplies invocation.
    [Symbol.for('cordis.tracker')]: { property: 'ctx', associate: service },
    ctx,
    async rpc(sessionId, action, args) {
      if (!localOwner(ctx, this.ctx.invocation?.peer)) throw Error('Local owner UI required')
      if (typeof sessionId !== 'string' || typeof action !== 'string' || !action ||
          !args || typeof args !== 'object' || Array.isArray(args)) throw Error('Invalid Codex request')
      if (sessionId === '') {
        if (action === 'listModelVisibility') return modelVisibility.list()
        if (action === 'saveModelVisibility') return modelVisibility.save(args.changes, this.ctx.invocation.peer.signal)
        throw Error('Invalid Codex request')
      }
      let agent = ctx.agents.get(sessionId)
      if (!agent) {
        const observation = await ctx.sessionQuery.observeSession(sessionId)
        try {
          if (observation.projections?.values.modelSelection?.next?.provider !== name) throw Error('Not a Codex session')
        } finally { observation[Symbol.dispose]() }
        const result = await ctx.sessionController.resolveAgent(sessionId)
        if (result.error) throw result.error
        agent = result.agent
      }
      this.ctx.invocation.peer.signal.throwIfAborted()
      if (agent?.model.current()?.provider !== name) throw Error('Not an active Codex session')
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
}
