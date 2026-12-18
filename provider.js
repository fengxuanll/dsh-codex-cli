'use strict'
const transport = require('./transport')
const provider = 'codex-cli'

function register(ctx, backend, cli, cwd) {
  const lifetime = new AbortController()
  ctx.effect(() => () => lifetime.abort())
  let catalog, expires = 0
  async function discover() {
    const rpc = await transport.connect({ cwd, cli, signal: lifetime.signal })
    try {
      const models = new Map(), seen = new Set()
      let cursor
      do {
        if (seen.has(cursor)) throw Error('Codex 模型分页异常')
        seen.add(cursor)
        const page = await rpc.call('model/list', { cursor })
        for (const m of page.data) {
          if (!m.model || m.hidden) continue
          const efforts = (m.supportedReasoningEfforts || []).map(({ reasoningEffort: id }) => ({ id, name: id }))
          const inputModalities = m.inputModalities?.includes('image') ? ['text', 'image'] : ['text']
          models.set(m.model, { provider, id: m.model, name: m.displayName || m.model, inputModalities,
            ...(efforts.length && { reasoning: { efforts, defaultEffort: m.defaultReasoningEffort } }) })
        }
        cursor = page.nextCursor
      } while (cursor)
      if (!models.size) throw Error('Codex CLI 未返回可用模型')
      return models
    } finally { await rpc.close() }
  }
  function models() {
    if (!catalog || Date.now() >= expires) {
      expires = Date.now() + 60000
      catalog = discover().catch(error => { catalog = null; throw error })
    }
    return catalog
  }
  function visibility(catalog, hidden) {
    return [...catalog.values()].map(({ id, name }) => ({ id, name, visible: !hidden.has(id) }))
  }
  // Keep only admitted user input, never replay derived history, title calls or retries.
  const steps = new WeakMap()
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (payload.modelSelection.provider === provider && decision.kind === 'enter') {
      steps.set(payload.agent, { messages: decision.messages.filter(m => m.source.kind !== 'runtime-context'), signal: payload.signal })
    } else steps.delete(payload.agent)
    return decision
  })
  async function* stream(options, model) {
    const agent = options.sessionId && ctx.agents.get(options.sessionId)
    const step = steps.get(agent)
    if (options.purpose || !step?.messages.length || agent.model.current()?.provider !== provider ||
        !step.messages.every(m => m.id && options.messages.some(v => v.role === 'user' && v.id === m.id))) {
      throw Error('Codex CLI 仅接受当前会话的新用户消息')
    }
    steps.delete(agent)
    const signal = options.signal ? AbortSignal.any([options.signal, step.signal]) : step.signal
    const effort = options.reasoningEffort ?? model.reasoning?.defaultEffort
    if (effort && !model.reasoning?.efforts.some(e => e.id === effort)) throw Error('Codex 不支持此推理强度')
    const text = await backend.run(agent, step.messages, signal, { model: model.id, effort })
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
  ctx.llm.registerAdapter([provider], {
    providerInfo: () => ({ id: provider, name: 'Codex CLI' }),
    providerRetryPolicy: () => undefined,
    imageRequestPricing: () => undefined,
    imageRequestTarget: (_, __, image) => ({ width: image.width, height: image.height, maxImageBytes: image.bytes, imageTargetBytes: image.bytes }),
    async listModels() {
      const catalog = await models()
      const hidden = backend.hiddenModels()
      return [...catalog.values()].filter(model => !hidden.has(model.id))
    },
    async resolveModel(_, id) {
      const model = (await models()).get(id)
      if (!model) throw Error('请重新选择 Codex CLI 当前支持的模型')
      return model
    },
    async prepareCall(route, id) {
      const model = await this.resolveModel(route, id)
      return { model, stream: options => stream(options, model) }
    },
  })
  return {
    async list() { return visibility(await models(), backend.hiddenModels()) },
    async save(changes, signal) {
      const catalog = await models()
      if (!Array.isArray(changes) || changes.length > catalog.size || changes.some(change =>
        !change || typeof change.id !== 'string' || !catalog.has(change.id) || typeof change.visible !== 'boolean') ||
        new Set(changes.map(change => change.id)).size !== changes.length) throw Error('Invalid or outdated Codex model visibility changes')
      signal.throwIfAborted()
      lifetime.signal.throwIfAborted()
      const hidden = backend.hiddenModels()
      let changed = false
      for (const { id, visible } of changes) {
        if (visible === !hidden.has(id)) continue
        changed = true
        if (visible) hidden.delete(id)
        else hidden.add(id)
      }
      if (changed) {
        backend.setHiddenModels(hidden)
        ctx.emit('llm/models-updated', provider)
      }
      return visibility(catalog, hidden)
    },
  }
}
module.exports = { register }
