'use strict'

const { randomUUID, createHash } = require('node:crypto')
const { mkdirSync, realpathSync } = require('node:fs')
const { join, relative } = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const transport = require('./transport')
const git = require('./git')

const text = value => ({ type: 'text', text: value, text_elements: [] })
const question = 'item/tool/requestUserInput'
const approvals = ['item/commandExecution/requestApproval', 'item/fileChange/requestApproval']
const terminal = ['completed', 'interrupted', 'failed']
// DSH displays the recommendation marker separately and may omit it from submitted answers.
const recommendationSuffix = /\s*(?:\((?:recommended|推荐)\)|（(?:recommended|推荐)）)\s*$/i
const clean = value => String(value).replace(/(Bearer\s+|(?:api[_-]?key|token|password)\s*[:=]\s*|sk-)[^\s,;]+/gi, '$1***').replace(/:\/\/[^/\s]*@/g, '://***@').slice(0, 1000)

function inputs(ctx, messages) {
  const result = []
  for (const message of messages) {
    if (message.source.kind !== 'user' || message.source.principal) throw Error('仅接受会话所有者输入')
    for (const part of message.content) {
      if (part.type === 'text') result.push(text(part.text))
      else if (part.type === 'image' || part.type === 'file') {
        const image = part.type === 'image'
        const path = image ? ctx.attachments.imageHostPath(part.attachment) : ctx.attachments.fileHostPath(part.attachment)
        if (!path) throw Error('附件无本机路径')
        result.push(image ? { type: 'localImage', path } : text(`文件引用 ${JSON.stringify(part.attachment.name)}: ${JSON.stringify(path)}`))
      } else throw Error('不支持的输入类型')
    }
  }
  if (!result.length) throw Error('消息为空')
  return result
}

function createBackend(ctx, config = {}) {
  const profile = createHash('sha256').update(process.env.DSH_PROFILE_DIR || 'desktop').digest('hex')
  const dir = join(process.env.LOCALAPPDATA || require('node:os').homedir(), 'dsh-codex-cli')
  mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(join(dir, profile + '.sqlite'))
  db.exec('CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, thread TEXT UNIQUE, data TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS preferences (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  const read = db.prepare('SELECT data FROM sessions WHERE id=?')
  const write = db.prepare('INSERT INTO sessions VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET thread=excluded.thread,data=excluded.data')
  const readHidden = db.prepare("SELECT value FROM preferences WHERE key='hidden-models'")
  const writeHidden = db.prepare("INSERT INTO preferences VALUES ('hidden-models',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value")
  const hiddenModels = () => new Set(JSON.parse(readHidden.get()?.value ?? '[]'))
  const sessions = new Map()
  const quotaLifetime = new AbortController()
  let quotaRead, quotaExpires = 0
  let disposed = false

  async function readLimits() {
    // A quota timeout must not close a session's active Codex transport.
    const { ordinaryUsageAllowed, rateLimits } = await transport.readRateLimits({ cwd: dir, cli: config.cli, signal: quotaLifetime.signal })
    const windows = [rateLimits?.primary, rateLimits?.secondary].filter(Boolean).map(({ usedPercent, windowDurationMins, resetsAt }) => ({ usedPercent, windowDurationMins, resetsAt }))
    return { allowed: ordinaryUsageAllowed ?? null, windows }
  }

  function limits() {
    if (!quotaRead || Date.now() >= quotaExpires) {
      quotaExpires = Infinity
      quotaRead = readLimits().then(value => {
        quotaExpires = Date.now() + 60000
        return value
      }, error => {
        quotaRead = null
        throw error
      })
    }
    return quotaRead
  }

  function get(agent) {
    if (disposed || ctx.workingDirectory.host(agent.session)) throw Error('仅支持本机活动会话')
    const cwd = realpathSync.native(ctx.workingDirectory.get(agent.session))
    const current = sessions.get(agent.id)
    if (current) {
      if (relative(current.data.cwd, cwd)) throw Error('工作目录已改变，请切回原目录')
      return current
    }
    const row = read.get(agent.id)
    const data = row ? JSON.parse(row.data) : { cwd, checkpoints: {} }
    if (relative(data.cwd, cwd)) throw Error('会话已绑定到其他目录')
    const s = { id: agent.id, agent, data, turns: [], requests: new Map(), revision: randomUUID(), status: data.pending ? 'unknown' : 'idle' }
    sessions.set(agent.id, s)
    return s
  }
  function check(s) {
    if (disposed || sessions.get(s.id) !== s) throw Error('会话已关闭')
  }
  function save(s) {
    check(s)
    write.run(s.id, s.data.threadId ?? null, JSON.stringify(s.data))
    changed(s)
  }
  function changed(s) { s.revision = randomUUID() }
  function view(s) {
    const { cwd, threadId, model, effort, checkpoints } = s.data
    return { cwd, threadId, model, effort, busy: !!s.busy, revision: s.revision, info: s.rpc?.info, error: s.error,
      status: s.status, usage: s.usage, turns: s.turns.map(t => ({ ...t, hasDiff: !!checkpoints[t.id]?.after })),
      requests: Array.from(s.requests)
        .filter(([, r]) => r.method === question && !r.controller)
        .map(([id, { params }]) => ({ id, method: question, params })) }
  }
  function deny(s) {
    for (const r of s.requests.values()) {
      r.controller?.abort()
      r.respond(r.method === question ? { answers: {} } : { decision: 'decline' })
    }
    s.requests.clear()
    changed(s)
  }
  function disconnect(s) {
    const rpc = s.rpc
    s.generation = null
    s.rpc = null
    s.controller?.abort()
    s.ready = false
    deny(s)
    if (s.data.pending) s.status = 'unknown'
    s.wait?.reject(Error('连接中断；执行结果未知，请同步历史，不要重复发送'))
    changed(s)
    return rpc?.close()
  }
  function request(s, method, params, respond, requestId) {
    if (!s.wait || s.stopping || params.threadId !== s.data.threadId || !params.turnId || params.turnId !== s.data.pending?.turnId ||
        !(approvals.includes(method) || method === question)) {
      return respond(method === question ? { answers: {} } : approvals.includes(method) ? { decision: 'decline' } : null)
    }
    const id = randomUUID()
    const entry = { method, params, respond, requestId }
    s.requests.set(id, entry)
    changed(s)
    if (method !== question) return approve(s, id, entry)
    if (ctx.connection?.allowsRemoteAuthorities === false && params.questions.length && !params.questions.some(q => q.isSecret)) {
      return askNative(s, id, entry)
    }
  }
  async function askNative(s, id, entry) {
    const controller = entry.controller = new AbortController()
    const questions = entry.params.questions
    let answers = {}
    try {
      const result = await ctx.userQuestions.ask({
        agent: s.agent,
        signal: controller.signal,
        questions: questions.map(({ id, header, question, options }) => ({ id, header, question, options })),
      })
      const entries = []
      for (const q of questions) {
        const answer = result.answers.find(a => a.id === q.id)
        const options = q.options ?? []
        const selected = answer?.selected?.[0]
        const option = options.find(o => o.label === selected) ??
          options.find(o => o.label.replace(recommendationSuffix, '') === selected)
        const value = option?.label ?? ((!options.length || q.isOther) ? answer?.custom : undefined)
        if (typeof value === 'string' && value.trim()) entries.push([q.id, { answers: [value] }])
      }
      answers = Object.fromEntries(entries)
    } catch (error) {
      if (error?.code === 'NO_PROVIDER' && s.requests.get(id) === entry) {
        delete entry.controller
        changed(s)
        return
      }
    }
    if (s.requests.get(id) !== entry || controller.signal.aborted) return
    s.requests.delete(id)
    changed(s)
    entry.respond({ answers })
  }
  async function approve(s, id, entry) {
    const { method, params, respond } = entry
    const controller = entry.controller = new AbortController()
    let outcome
    try {
      // DSH can route native approvals to any connected owner. Keep Codex grants local.
      if (ctx.connection?.allowsRemoteAuthorities === false) {
        const command = method === approvals[0]
        const toolName = command ? 'Codex CLI · Command execution' : 'Codex CLI · File changes'
        const { threadId, turnId, itemId, ...details } = params
        const item = s.turns.at(-1)?.items.find(candidate => candidate.id === itemId)
        const scope = JSON.stringify({
          cwd: item?.cwd ?? s.data.cwd, command: item?.command, ...details, changes: item?.changes,
        }, null, 2)
        outcome = await ctx.approval.request({
          agent: s.agent, toolName, signal: controller.signal,
          displayReason: {
            en: `Allowing once may let Codex operate outside the sandbox.\n${scope}`,
            zh: `单次允许可能让 Codex 越过沙箱执行。\n${scope}`,
          },
        })
      }
    } catch {
      outcome = 'unavailable'
    }
    if (s.requests.get(id) !== entry || controller.signal.aborted) return
    s.requests.delete(id)
    changed(s)
    respond({ decision: outcome === 'allowed-once' ? 'accept' : outcome === 'cancelled' ? 'cancel' : 'decline' })
  }
  function answer(s, { id, decision, answers }) {
    const r = s.requests.get(id)
    if (r?.method !== question || r.controller || s.stopping || r.params.turnId !== s.data.pending?.turnId) throw Error('请求已失效')
    const result = { answers: {} }
    if (answers && !['decline', 'cancel'].includes(decision)) {
      result.answers = Object.fromEntries(r.params.questions.map(q => {
        const values = answers[q.id]?.answers
        if (!Array.isArray(values) || values.length !== 1 || typeof values[0] !== 'string' || !values[0].trim() ||
            (q.options?.length && !q.isOther && !q.options.some(o => o.label === values[0]))) throw Error('回答格式错误')
        return [q.id, { answers: values }]
      }))
    }
    s.requests.delete(id)
    changed(s)
    if (!r.respond(result)) throw Error('请求已过期')
    return true
  }
  function event(s, method, p) {
    if (method === 'approval/timeout' || method === 'serverRequest/resolved') {
      for (const [id, r] of s.requests) {
        if (r.requestId !== p.requestId) continue
        s.requests.delete(id)
        r.controller?.abort()
      }
      return changed(s)
    }
    if (!s.data.threadId || p.threadId !== s.data.threadId) return
    if (method === 'thread/tokenUsage/updated') { s.usage = p.tokenUsage; return changed(s) }
    const pending = s.data.pending
    if (!pending || !s.wait) return
    if (method === 'turn/started' && !pending.turnId) started(s, p.turn)
    if (!pending.turnId || (p.turnId ?? p.turn?.id) !== pending.turnId) return
    const turn = s.turns.at(-1)
    if (method === 'turn/completed') {
      if (p.turn.items?.length) turn.items = p.turn.items
      turn.status = p.turn.status
      deny(s)
      s.wait.resolve(p.turn)
    } else if (method === 'turn/plan/updated') turn.plan = p.plan
    else if (method === 'item/started' || method === 'item/completed') {
      const i = turn.items.findIndex(x => x.id === p.item.id)
      if (i < 0) turn.items.push(p.item)
      else turn.items[i] = p.item
    } else {
      const item = turn.items.find(x => x.id === p.itemId)
      if (!item) return
      if (method === 'item/agentMessage/delta' || method === 'item/plan/delta') item.text = (item.text || '') + p.delta
      else if (method === 'item/commandExecution/outputDelta') item.aggregatedOutput = (item.aggregatedOutput || '') + p.delta
      else return
    }
    changed(s)
  }
  function started(s, turn) {
    if (!turn?.id) throw Error('无效的 Codex 回合')
    if (s.data.pending.turnId) {
      if (s.data.pending.turnId !== turn.id) throw Error('回合标识不一致')
      return
    }
    s.data.pending.turnId = turn.id
    s.turns.push({ ...turn, items: turn.items || [] })
    save(s)
  }
  async function open(s) {
    if (s.rpc) return s.rpc
    const generation = s.generation = randomUUID()
    const active = () => s.generation === generation && sessions.get(s.id) === s
    const controller = s.controller = new AbortController()
    const rpc = await transport.connect({ cwd: s.data.cwd, cli: config.cli, signal: controller.signal,
      onEvent(method, p) {
        if (!active()) return
        try { event(s, method, p) } catch { disconnect(s) }
      },
      onRequest(...args) { if (active()) request(s, ...args) },
      onClose() { if (active()) disconnect(s) },
    })
    if (!active()) { await rpc.close(); throw Error('Codex 连接失效') }
    s.rpc = rpc
    changed(s)
    return rpc
  }
  async function bind(s, id = s.data.threadId) {
    if (s.ready) return
    const rpc = await open(s)
    const { cwd, pending } = s.data
    let model = s.data.model, effort = s.data.effort
    if (!model && !id) {
      const { data } = await rpc.call('model/list', {})
      const choice = data.find(m => m.isDefault) || data[0]
      model = choice?.model
      effort = choice?.defaultReasoningEffort
      if (!model) throw Error('当前账号没有可用模型')
    }
    const result = await rpc.call(id ? 'thread/resume' : 'thread/start', { ...rpc.policy, cwd, model, ...(id && { threadId: id }) })
    check(s)
    try {
      transport.verify(result, cwd)
      const thread = result.thread
      if (!thread.id || (id && thread.id !== id) || rpc !== s.rpc) throw Error('线程校验失败')
      const old = s.data
      s.data = { ...old, threadId: thread.id, model: old.model || result.model, effort: effort ?? result.reasoningEffort }
      try { save(s) } catch (e) { s.data = old; throw e }
      s.turns = thread.turns
      const last = s.turns.at(-1)
      const matched = pending && s.turns.find(t => pending.turnId ? t.id === pending.turnId : t.items.some(i => i.type === 'userMessage' && i.clientId === pending.clientId))
      if (matched && terminal.includes(matched.status)) {
        delete s.data.pending
        save(s)
      }
      s.status = thread.status.type === 'active' ? 'running' : s.data.pending || thread.status.type === 'systemError' || last?.status === 'inProgress' ? 'unknown' : last?.status || 'idle'
      s.ready = true
      changed(s)
    } catch (e) { await disconnect(s); throw e }
  }
  async function runTurn(s, messages, signal) {
    const input = inputs(ctx, messages)
    signal.throwIfAborted()
    await bind(s)
    const { cwd, threadId, model, effort } = s.data
    if (s.data.pending || ['running', 'unknown'].includes(s.status)) throw Error('上轮尚未确认，禁止重复发送')
    const before = await git.snapshot(cwd)
    check(s)
    signal.throwIfAborted()
    const clientId = randomUUID()
    s.data.pending = { clientId, before }
    s.status = 'running'
    save(s) // Write intent before the only turn/start attempt, including across Host crashes.
    const wait = s.wait = Promise.withResolvers()
    wait.promise.catch(() => {})
    let timer
    const stop = () => {
      s.stopping = true
      deny(s)
      const turnId = s.data.pending?.turnId
      if (!turnId) { disconnect(s); return }
      timer = setTimeout(() => disconnect(s), 10000)
      s.rpc?.call('turn/interrupt', { threadId, turnId }).catch(() => { if (s.wait === wait) disconnect(s) })
    }
    signal.addEventListener('abort', stop, { once: true })
    try {
      const result = await s.rpc.call('turn/start', { threadId, input, model, effort, clientUserMessageId: clientId })
      started(s, result.turn)
      if (terminal.includes(result.turn.status)) wait.resolve(result.turn)
      if (signal.aborted && !timer) stop()
      const turn = await wait.promise
      if (!terminal.includes(turn.status)) throw Error('回合状态未知')
      s.status = turn.status
      delete s.data.pending
      save(s)
      if (before) {
        const after = await git.snapshot(cwd)
        s.data.checkpoints[turn.id] = { before, after }
        save(s)
      }
      if (turn.status !== 'completed') throw Error(clean(turn.error?.message || turn.status))
      return s.turns.at(-1).items.filter(i => i.type === 'agentMessage').map(i => i.text).join('\n\n') || 'Codex 已完成操作。'
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      s.wait = null
      s.stopping = false
      deny(s)
      if (s.data.pending) await disconnect(s)
    }
  }
  async function exclusive(s, fn) {
    if (s.busy) throw Error('当前会话操作尚未结束')
    s.busy = true
    s.error = undefined
    changed(s)
    try { return await fn() }
    catch (e) { s.error = clean(e.message); throw Error(s.error) }
    finally { s.busy = false; changed(s) }
  }
  async function action(agent, name, args = {}) {
    const s = get(agent)
    const { cwd, threadId, checkpoints } = s.data
    if (name === 'state') return args.revision === s.revision ? null : view(s)
    if (name === 'answer') return answer(s, args)
    if (name === 'limits') return limits()
    if (name === 'steer') {
      const expectedTurnId = s.data.pending?.turnId
      if (!s.wait || !expectedTurnId || s.stopping || typeof args.text !== 'string' || !args.text.trim()) throw Error('无法补充指令')
      await s.rpc.call('turn/steer', { threadId, expectedTurnId, input: [text(args.text)] })
      return true
    }
    const job = exclusive(s, async () => {
      if (name === 'connect' || name === 'sync') {
        if (name === 'sync') await disconnect(s)
        await open(s)
        if (threadId) await bind(s)
        return view(s)
      }
      if (name === 'models') return (await open(s)).call('model/list', {})
      if (name === 'list') return (await open(s)).call('thread/list', { currentAccountOnly: true, cwd, limit: 50, cursor: args.cursor })
      if (s.data.pending || ['running', 'unknown'].includes(s.status)) throw Error('请先同步未决回合')
      if (name === 'import') {
        if (threadId || !/^[a-f0-9-]{36}$/i.test(args.threadId)) throw Error('只能在新会话导入')
        const { data } = await (await open(s)).call('thread/list', { currentAccountOnly: true, cwd, includedThreadIds: [args.threadId] })
        if (!data.some(t => t.id === args.threadId && !relative(t.cwd, cwd))) throw Error('线程不属于当前账号和工作目录')
        await bind(s, args.threadId)
      } else if (name === 'worktree') {
        if (threadId) throw Error('已绑定线程，不能切换目录')
        await disconnect(s)
        const path = await git.worktree(cwd, args.branch)
        check(s)
        s.data.cwd = await ctx.workingDirectory.set(agent, path)
        save(s)
      } else if (name === 'settings') {
        if (typeof args.model !== 'string' || !/^[\w./:-]{1,128}$/.test(args.model) || ![null, undefined, 'none', 'minimal', 'low', 'medium', 'high', 'xhigh'].includes(args.effort)) throw Error('模型或推理强度无效')
        Object.assign(s.data, { model: args.model, effort: args.effort })
        save(s)
      } else if (name === 'rollback') {
        if (!threadId || !Number.isSafeInteger(args.numTurns) || args.numTurns < 1) throw Error('回退轮数无效')
        await bind(s)
        const turn = s.turns.at(-args.numTurns)
        if (!turn || turn.id !== args.beforeTurnId || s.turns.at(-1).id !== args.expectedLastId || s.status === 'running' || s.status === 'unknown') throw Error('回合已改变，请重新确认')
        try { await s.rpc.call('thread/revert', { threadId, beforeTurnId: turn.id }) }
        finally { await disconnect(s) }
        await bind(s)
      } else {
        const point = checkpoints[args.turnId]
        if (name === 'diff' || name === 'restore') {
          if (!point?.after) throw Error('无可用检查点')
          if (name === 'diff') return git.diff(cwd, point.before, point.after)
        }
        const operation = confirm => {
          if (name === 'restore') return git.restore(cwd, point.before, point.after, confirm)
          if (name === 'commit') return git.commit(cwd, args.message, confirm, args.paths)
          if (name === 'pr') return git.pr(cwd, confirm)
          throw Error('未知操作')
        }
        const preview = await operation(false)
        if (args.confirm !== true) { s.preview = { name, preview, turnId: args.turnId }; return preview }
        const last = s.preview
        s.preview = null
        if (!last || last.name !== name || last.turnId !== args.turnId || last.preview !== preview || preview !== args.preview) throw Error('请重新预览后确认')
        check(s)
        return operation(true)
      }
      return true
    })
    if (name !== 'connect' || s.connecting) return job
    s.connecting = job
    try { return await job } finally { s.connecting = null }
  }
  function remove(agent) {
    const s = sessions.get(agent.id)
    if (!s) return
    sessions.delete(agent.id)
    return disconnect(s)
  }
  return { action, remove, dir, hiddenModels,
    setHiddenModels(hidden) { writeHidden.run(JSON.stringify([...hidden])) },
    async run(agent, messages, signal, selection) {
      const s = get(agent)
      if (s.connecting) await s.connecting
      return exclusive(s, () => {
        if (selection) Object.assign(s.data, selection)
        return runTurn(s, messages, signal)
      })
    },
    async dispose() {
      if (disposed) return
      disposed = true
      quotaLifetime.abort()
      const closing = Array.from(sessions.values(), remove)
      db.close()
      await Promise.allSettled(closing)
    },
  }
}
module.exports = { createBackend }
