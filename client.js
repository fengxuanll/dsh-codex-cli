'use strict'

;(() => {
  const id = '@local/dsh-codex-cli'
  const slot = 'conversation.input.dock'
  const isCodex = (sessions, sessionId) => sessions.byId[sessionId]?.projectionValues?.agentPreset === 'codex-cli'

  function patchPath(name) {
    if (name.startsWith('"')) {
      // Git quotes non-ASCII filename bytes as octal escapes, not JSON Unicode escapes.
      try {
        const bytes = JSON.parse(name.replace(/\\(\\|[0-7]{3})/g, (raw, oct) =>
          oct.length === 1 ? raw : `\\u00${parseInt(oct, 8).toString(16).padStart(2, '0')}`))
        name = new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0)))
      } catch { return name }
    }
    return name.replace(/^[ab]\//, '')
  }

  function diffRows(diff) {
    let from, to, before, after
    return diff.split(/\r?\n/).map(text => {
      const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text)
      if (text.startsWith('diff --git ')) from = to = before = after = undefined
      else if (hunk) { before = Number(hunk[1]); after = Number(hunk[2]) }
      else if (before === undefined) {
        if (text.startsWith('--- ')) from = patchPath(text.slice(4).split('\t')[0])
        if (text.startsWith('+++ ')) to = patchPath(text.slice(4).split('\t')[0])
      } else if (/^[ +\-]/.test(text)) {
        const removed = text[0] === '-'
        const line = removed ? before : after
        if (!removed) after++
        if (text[0] !== '+') before++
        return { text, file: removed ? from : to, line, removed }
      }
      return { text }
    })
  }

  function insertComment(actions, row, comment, oldLabel) {
    const span = actions.captureInsertion()
    const path = JSON.stringify(row.file)
    return actions.insertText(`\n${path}:${row.line}${row.removed ? ` (${oldLabel})` : ''}\n> ${row.text}\n${comment}\n`,
      { ...span, start: span.end })
  }

  async function rpc(remote, sessionId, action, args = {}) {
    const result = await remote.codexBackend.rpc(sessionId, action, args)
    if (!result.ok) throw Error(result.error.message)
    return result.value
  }

  if (typeof window === 'undefined') {
    module.exports = { diffRows, insertComment, isCodex, rpc }
    return
  }

  window.__ModuleLoader__.load({ id, factory(require) {
    const { createElement: h, useState, useEffect, useRef, useMemo } = require('react')
    const copy = {
      idle: ['就绪', 'Ready'], connecting: ['连接中', 'Connecting'], running: ['执行中', 'Running'],
      failed: ['失败', 'Failed'], interrupted: ['已中断', 'Interrupted'], completed: ['已完成', 'Completed'],
      unknown: ['状态未知', 'Unknown status'], inProgress: ['进行中', 'In progress'], pending: ['待办', 'Pending'],
      connect: ['检查连接', 'Check connection'], sync: ['重新同步', 'Resync'], settings: ['设置', 'Settings'],
      activity: ['执行记录', 'Activity'], history: ['导入', 'Import'], review: ['审查', 'Review'],
      approval: ['需要批准', 'Approval required'], accept: ['允许一次', 'Allow once'], decline: ['拒绝', 'Decline'],
      cancel: ['取消', 'Cancel'], answer: ['提交回答', 'Send answers'], other: ['其他回答', 'Other answer'],
      steer: ['立即补充', 'Steer now'], steerHint: ['补充当前任务，不加入队列', 'Adjust this turn without queuing'],
      model: ['模型', 'Model'], effort: ['推理强度', 'Reasoning effort'], save: ['保存', 'Save'],
      models: ['读取可用模型', 'Load available models'], worktree: ['创建并使用工作树', 'Create and use worktree'],
      branch: ['新分支名', 'New branch name'], more: ['加载更多', 'Load more'], noHistory: ['没有可导入的线程', 'No threads to import'],
      checkout: ['工作树', 'Worktree'], bound: ['目录已绑定。要换工作树，请新建 Codex 会话。', 'Directory bound. Create another Codex session to switch worktrees.'],
      shared: ['直接发送将使用当前目录，不隔离其他会话。', 'Sending now uses this directory without isolation.'],
      empty: ['在下方输入消息开始任务', 'Send a message below to start'], user: ['你', 'You'],
      plan: ['计划', 'Plan'], reasoning: ['推理摘要', 'Reasoning summary'], turn: ['轮次', 'Turn'],
      import: ['导入线程', 'Import thread'], rollback: ['回退对话', 'Roll back conversation'],
      rollbackHint: ['从这轮起移除 Codex 上下文，不修改文件或 DSH 聊天记录。', 'Remove this and later turns from Codex context only. Files and DSH chat stay unchanged.'],
      diff: ['查看差异', 'View diff'], restore: ['还原文件', 'Restore files'], old: ['原文件', 'Original'],
      commit: ['提交', 'Commit'], paths: ['每行一个仓库相对路径；留空仅提交暂存区', 'One repo-relative path per line. Leave empty for staged files only.'],
      message: ['提交说明', 'Commit message'], pr: ['推送并创建 PR', 'Push and open PR'],
      preview: ['预览', 'Preview'], confirm: ['确认', 'Confirm'], close: ['关闭', 'Close'],
      comment: ['行评', 'Line comment'], insert: ['加入输入框', 'Insert into draft'],
      locked: ['当前无法插入，请检查输入框后重试。', 'Cannot insert now. Check the composer and retry.'],
      added: ['已加入输入框，请检查后发送。', 'Added to draft. Review before sending.'],
      noDiff: ['没有文件差异', 'No file changes'], done: ['操作成功', 'Done'], details: ['详细信息', 'Details'],
      thread: ['线程', 'Thread'], usage: ['用量', 'Usage'], follow: ['回到最新', 'Jump to latest'],
      quota: ['查询额度', 'Check limits'], unavailable: ['当前无法使用普通额度', 'Included usage unavailable'],
      available: ['普通额度可用', 'Included usage available'], unknownLimit: ['未提供额度许可状态', 'Usage permission unavailable'],
      reset: ['预计重置', 'Estimated reset'], minutes: ['分钟', 'min'], used: ['已用', 'used'],
      risk: ['单次批准可能允许操作越过沙箱，请核对命令、目录及权限。', 'Approving once may bypass the sandbox. Check the command, directory and permissions.'],
      scope: ['仅列出当前账号和目录的线程。导入后本会话将绑定选中的线程。', 'Only threads for this account and directory are listed. Import binds the session to the selected thread.'],
      default: ['默认', 'Default'], back: ['返回', 'Back'],
    }
    const css = `
      .cc-dock{box-sizing:border-box;flex:none;margin:0 auto;width:calc(100% - 32px);max-width:800px;font:inherit;font-size:13px;line-height:1.55;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:12px;overflow:hidden;overflow-wrap:anywhere;white-space:normal}
      .cc-dock *{box-sizing:border-box;min-width:0;max-width:100%}
      .cc-dock .cc-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
      .cc-dock header{padding:5px 10px}
      .cc-dock button,.cc-dock :is(input,select,textarea){font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:4px 8px}
      .cc-dock :is(input,textarea):not([type=radio]){flex:1 1 10em;width:100%}
      .cc-dock button,.cc-dock summary{cursor:pointer;text-align:start;white-space:normal}
      .cc-dock summary{padding:4px 0}
      .cc-dock header button{background:none;border-color:transparent}
      .cc-dock button:hover:not(:disabled),.cc-dock [aria-pressed=true]{background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-brand-primary)}
      .cc-dock :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
      .cc-dock button:disabled{opacity:.55;cursor:default}
      .cc-dock progress{display:block;width:100%;height:3px;accent-color:var(--dsw-alias-brand-primary)}
      .cc-dock .cc-body{max-height:38dvh;overflow:auto;overscroll-behavior:contain;padding:8px 12px;border-top:1px solid var(--dsw-alias-border-l1)}
      .cc-dock .cc-stack{display:grid;gap:8px;grid-template-columns:minmax(0,1fr)}
      .cc-dock pre{font:13px/1.55 ui-monospace,Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;margin:4px 0;user-select:text;max-height:none;overflow:visible}
      .cc-dock .cc-text{white-space:pre-wrap;user-select:text}
      .cc-dock small{font-size:12px;color:var(--dsw-alias-label-secondary)}
      .cc-dock .cc-note{padding:4px 12px;max-height:12dvh;overflow:auto}
      .cc-dock [role=alert],.cc-dock .cc-del{color:var(--dsw-alias-state-error-primary)}
      .cc-dock .cc-add{color:var(--dsw-alias-state-success-primary)}
      .cc-dock .cc-code{display:block;width:100%;font:12px/1.6 ui-monospace,Consolas,monospace;white-space:pre-wrap;border:none;background:none;padding:0 3px}
      .cc-dock .cc-code b{display:inline-block;min-width:4em;font-weight:400;text-align:right;padding-right:1em;color:var(--dsw-alias-label-secondary)}
      @media(pointer:coarse){.cc-dock :is(input,textarea,select){font-size:16px}.cc-dock button{min-height:36px}}
    `
    const pretty = value => typeof value === 'string' ? value : JSON.stringify(value, null, 2)
    const button = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label)
    const field = (name, label, props) => h('input', { name, placeholder: label, 'aria-label': label, required: true, ...props })
    const submit = (label, disabled = false) => h('button', { type: 'submit', disabled }, label)
    const form = (fn, ...children) => h('form', { className: 'cc-stack', onSubmit(event) {
      event.preventDefault(); event.stopPropagation(); fn(new FormData(event.currentTarget), event.currentTarget)
    } }, ...children)
    const status = (t, key) => Object.hasOwn(copy, key) ? t(key) : key

    function Item({ item, t }) {
      const { type, text, command, aggregatedOutput, exitCode } = item
      if (type === 'agentMessage' || type === 'plan' || type === 'userMessage') {
        return h('div', { className: 'cc-text' }, h('strong', null, type === 'agentMessage' ? 'Codex' : t(type === 'plan' ? 'plan' : 'user')), '  ',
          text ?? item.content?.map(c => c.text ?? c.path ?? c.type).join('\n'))
      }
      if (type === 'reasoning' && !item.summary?.length) return null
      const title = command ?? item.tool ?? item.changes?.map(c => c.path).join(', ') ?? status(t, type)
      const output = command ? [item.cwd, command, aggregatedOutput].join('\n') : type === 'reasoning' ? item.summary.join('\n') : pretty(item)
      return h('details', null, h('summary', null, String(title).slice(0, 140), ' ',
        h('small', null, status(t, item.status), exitCode != null && ` (${exitCode})`)), h('pre', null, output))
    }

    function Request({ req, turn, t, run, busy }) {
      const [choices, choose] = useState({})
      const { params, method, id } = req
      const answer = (decision, answers) => run('answer', { id, decision, ...(answers && { answers }) })
      const cancel = button(t('cancel'), () => answer('cancel'), { disabled: busy })
      if (method === 'item/tool/requestUserInput') {
        const questions = params.questions
        return form(data => answer('accept', Object.fromEntries(questions.map((q, i) =>
          [q.id, { answers: [q.options?.[choices[i]]?.label ?? data.get(`other${i}`)] }]))),
          questions.map((q, i) => h('div', { className: 'cc-stack', key: q.id },
            h('strong', null, q.header, ' ', q.question),
            q.options?.map((opt, j) => h('label', { key: j },
              h('input', { type: 'radio', name: `option${i}`, required: true, onChange: () => choose({ ...choices, [i]: j }) }), ' ', opt.label, ' ', h('small', null, opt.description))),
            !!q.options?.length && q.isOther && h('label', null, h('input', { type: 'radio', name: `option${i}`, onChange: () => choose({ ...choices, [i]: -1 }) }), ' ', t('other')),
            (!q.options?.length || choices[i] === -1) && field(`other${i}`, t('other'), { type: q.isSecret ? 'password' : 'text', autoComplete: 'off' }))),
          h('div', { className: 'cc-row' }, submit(t('answer'), busy), cancel))
      }
      const item = turn?.items.find(it => it.id === params.itemId)
      return h('div', { className: 'cc-stack' }, h('strong', null, t('approval'), ' · ', method),
        h('pre', null, pretty(params)), item?.changes && h('pre', null, pretty(item.changes)), h('strong', null, t('risk')),
        h('div', { className: 'cc-row' }, button(t('decline'), () => answer('decline'), { disabled: busy }),
          button(t('accept'), () => answer('accept'), { disabled: busy })))
    }

    function Diff({ diff, inputActions, t, notify }) {
      const rows = useMemo(() => diffRows(diff), [diff])
      const [selected, select] = useState(null)
      const [limit, setLimit] = useState(400)
      if (!diff) return t('noDiff')
      return h('div', null, rows.slice(0, limit).map((row, index) => {
        const className = 'cc-code ' + (row.text.startsWith('+') ? 'cc-add' : row.removed ? 'cc-del' : '')
        if (!row.file) return h('span', { key: index, className }, row.text)
        const label = `${t('comment')} ${row.file}:${row.line}`
        return h('div', { key: index }, button([h('b', { key: 'line' }, row.line), row.text], () => select(index),
          { title: label, 'aria-label': `${label} ${row.text}`, className }),
        index === selected && form(data => {
          if (!insertComment(inputActions, row, data.get('comment'), t('old'))) return notify(t('locked'))
          select(null); notify(t('added'))
        }, field('comment', label, { autoFocus: true }), h('div', { className: 'cc-row' },
          submit(t('insert')), button(t('cancel'), () => select(null)))))
      }), rows.length > limit && button(t('more'), () => setLimit(limit + 400)))
    }

    function Settings({ s, t, run, locked }) {
      const [models, setModels] = useState([])
      const [limits, setLimits] = useState(null)
      const [model, setModel] = useState(s.model || '')
      const selected = models.find(m => m.model === model)
      const efforts = selected?.supportedReasoningEfforts.map(x => x.reasoningEffort) ?? ['none', 'minimal', 'low', 'medium', 'high', 'xhigh']
      return h('div', { className: 'cc-stack' }, h('div', null, s.cwd),
        s.threadId && h('small', null, `${t('thread')}: ${s.threadId}`),
        s.info && h('div', null, [s.info.account, s.info.version, s.info.cli].filter(Boolean).join(' · ')),
        h('div', { className: 'cc-row' }, button(t('connect'), () => run('connect'), { disabled: locked }),
          button(t('sync'), () => run('sync'), { disabled: s.busy }),
          button(t('quota'), () => { setLimits(null); run('limits', {}, setLimits) }, { disabled: s.busy }),
          button(t('models'), () => run('models', {}, result => {
            setModels(result.data)
            setModel(model || (result.data.find(m => m.isDefault) || result.data[0])?.model || '')
          }), { disabled: locked })),
        limits && h('div', { role: 'status' }, t(limits.allowed === null ? 'unknownLimit' : limits.allowed ? 'available' : 'unavailable'),
          limits.windows.map((w, i) => h('div', { key: i }, `${w.windowDurationMins ?? '—'} ${t('minutes')} · ${t('used')} ${w.usedPercent}%`,
            w.resetsAt && ` · ${t('reset')} ${new Date(w.resetsAt * 1000).toLocaleString()}`))),
        form(data => run('settings', { model, effort: data.get('effort') || null }),
          h('div', { className: 'cc-row' }, t('model'), models.length ? h('select', { 'aria-label': t('model'), value: model, onChange: e => setModel(e.target.value) },
            !selected && h('option', { value: model }, model), models.map(m => h('option', { value: m.model, key: m.id }, m.displayName || m.model)))
            : field('model', t('model'), { value: model, onChange: e => setModel(e.target.value) }),
          t('effort'), h('select', { key: model, name: 'effort', 'aria-label': t('effort'), defaultValue: model === s.model ? s.effort || '' : selected?.defaultReasoningEffort || '' },
            h('option', { value: '' }, t('default')), efforts.map(x => h('option', { key: x }, x))), submit(t('save'), locked))),
        s.threadId && h('small', null, t('bound')),
        s.usage && h('details', null, h('summary', null, t('usage')), h('pre', null, pretty(s.usage))))
    }

    function Activity({ s, t, locked, inspect, confirm, live }) {
      const [limit, setLimit] = useState(8)
      const scroll = useRef(null)
      const [follow, setFollow] = useState(true)
      useEffect(() => {
        if (follow && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
      }, [s.revision, follow])
      const turns = live ? s.turns.slice(-1) : s.turns.slice(-limit)
      return h('div', { className: 'cc-body cc-stack', ref: scroll, onScroll(e) {
        const el = e.currentTarget
        setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 12)
      } }, !live && s.turns.length > limit && button(t('more'), () => setLimit(limit + 8)),
      !turns.length && !live && t('empty'), turns.map((turn, i) => {
        const numTurns = turns.length - i
        return h('div', { className: 'cc-stack', key: turn.id },
          !live && h('div', { className: 'cc-row' }, h('strong', null, `${t('turn')} ${s.turns.length - numTurns + 1}`),
            h('small', null, status(t, turn.status)), turn.hasDiff && button(t('diff'), () => inspect(turn.id), { disabled: locked }),
            button(t('rollback'), () => confirm('rollback', { numTurns, beforeTurnId: turn.id, expectedLastId: s.turns.at(-1).id }, `${t('rollbackHint')} (${numTurns})`), { disabled: locked })),
          turn.items.filter(item => !live || item.type !== 'userMessage').map(item => h(Item, { key: item.id, item, t })),
          turn.plan?.map((p, j) => h('div', { key: j }, h('small', null, status(t, p.status)), ' ', p.step)))
      }), !follow && live && button(t('follow'), () => setFollow(true), { style: { position: 'sticky', bottom: 0 } }))
    }

    function Panel({ sessionId, remote, inputActions, t }) {
      const [s, setState] = useState(null)
      const [tab, setTab] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [offline, setOffline] = useState('')
      const [notice, notify] = useState('')
      const [refresh, update] = useState(0)
      const [pending, setPending] = useState(null)
      const [threads, setThreads] = useState(null)
      const [review, setReview] = useState(null)
      const commitDraft = useRef({})
      const auto = useRef(true)
      useEffect(() => {
        let stopped = false, timer, revision, delay = 1200
        async function poll() {
          try {
            const state = await rpc(remote, sessionId, 'state', revision ? { revision } : {})
            if (stopped) return
            setOffline('')
            if (state) {
              revision = state.revision
              delay = state.busy || state.status === 'running' ? 240 : 1200
              setState(state)
              if (auto.current) {
                auto.current = false
                if (state.threadId && !state.info && !state.busy && state.status !== 'running') run('connect')
              }
            }
          } catch (e) { if (!stopped) setOffline(e.message); delay = 4000 }
          if (!stopped) timer = setTimeout(poll, delay)
        }
        poll()
        return () => { stopped = true; clearTimeout(timer) }
      }, [sessionId, refresh])

      async function run(action, args = {}, onSuccess) {
        if (busy) return
        setBusy(true); setError(''); notify('')
        try {
          const value = await rpc(remote, sessionId, action, args)
          if (onSuccess) onSuccess(value)
          else if (action !== 'answer') notify(typeof value === 'string' ? value : t('done'))
        } catch (e) { setError(e.message) }
        finally { setBusy(false); update(x => x + 1) }
      }
      const running = s?.status === 'running'
      const locked = busy || !!s?.busy || running || s?.status === 'unknown' || !!offline
      const request = s?.requests[0]
      const confirm = (action, args, preview) => setPending({ action, args, preview })
      const preview = (action, args = {}) => run(action, args, result => confirm(action, args, result))
      const inspect = turnId => run('diff', { turnId }, diff => { setReview({ turnId, diff }); setTab('review') })
      const list = cursor => run('list', cursor ? { cursor } : {}, page => setThreads({ ...page, data: cursor ? [...threads.data, ...page.data] : page.data }))
      function choose(next) {
        setTab(tab === next ? null : next); setPending(null); setError(''); notify('')
        if (next === 'history' && tab !== next) list()
        if (next === 'review') setReview(null)
      }
      function execute() {
        const { action, args, preview } = pending
        setPending(null)
        run(action, ['rollback', 'import'].includes(action) ? args : { ...args, preview, confirm: true }, value => {
          if (action === 'commit') commitDraft.current = {}
          notify(typeof value === 'string' ? value : t('done'))
          setReview(null); setTab(action === 'import' || action === 'rollback' ? 'activity' : null)
        })
      }
      function content() {
        if (request) return h(Request, { key: request.id, req: request, turn: s.turns.at(-1), t, run, busy })
        if (pending) return h('div', { className: 'cc-stack' }, h('strong', null, t(pending.action)),
          h('pre', null, pending.preview || t('noDiff')), h('div', { className: 'cc-row' },
            button(t('cancel'), () => setPending(null)), button(`${t('confirm')} · ${t(pending.action)}`, execute, { disabled: locked || !pending.preview })))
        if (tab === 'settings') return h(Settings, { s, t, run, locked })
        if (tab === 'checkout' && !s.threadId) return form(data => run('worktree', { branch: data.get('branch') }, () => setTab(null)),
          h('div', null, s.cwd), h('small', null, t('shared')),
          h('div', { className: 'cc-row' }, field('branch', t('branch')), submit(t('worktree'), locked)))
        if (tab === 'history') return h('div', { className: 'cc-stack' }, h('small', null, t('scope'), ' ', s.cwd),
          threads?.data.length === 0 && t('noHistory'), threads?.data.map(thread => {
            const title = `${thread.name || thread.preview || thread.id} · ${new Date(thread.updatedAt * 1000).toLocaleString()}`
            return button(title, () => confirm('import', { threadId: thread.id }, [title, thread.cwd, thread.id].join('\n')), { key: thread.id, disabled: locked })
          }), threads?.nextCursor && button(t('more'), () => list(threads.nextCursor), { disabled: locked }))
        if (tab === 'review') {
          if (review) return h('div', { className: 'cc-stack' }, h('div', { className: 'cc-row' }, button(t('back'), () => setReview(null)),
            button(`${t('preview')} · ${t('restore')}`, () => preview('restore', { turnId: review.turnId }), { disabled: locked || !review.diff }), h('small', null, t('comment'), ' · ', t('insert'))),
          h(Diff, { diff: review.diff, inputActions, t, notify }))
          return h('div', { className: 'cc-stack' }, h('div', { className: 'cc-row' }, s.cwd),
            h('div', { className: 'cc-row' }, s.turns.map((turn, i) => turn.hasDiff && button(`${t('turn')} ${i + 1} · ${t('diff')}`, () => inspect(turn.id), { key: turn.id, disabled: locked }))),
            form(data => preview('commit', { message: data.get('message'), paths: data.get('paths').split(/\r?\n/).filter(Boolean) }),
              field('message', t('message'), { defaultValue: commitDraft.current.message, onChange: e => { commitDraft.current.message = e.target.value } }),
              h('textarea', { name: 'paths', defaultValue: commitDraft.current.paths, onChange: e => { commitDraft.current.paths = e.target.value }, 'aria-label': t('paths'), placeholder: t('paths'), rows: 2 }),
              h('div', { className: 'cc-row' }, submit(`${t('preview')} · ${t('commit')}`, locked),
                button(`${t('preview')} · ${t('pr')}`, () => preview('pr'), { disabled: locked }))))
        }
      }
      const issue = offline || error || s?.error
      return h('section', { className: 'cc-dock', 'aria-label': 'Codex CLI' }, h('style', null, css),
        h('header', { className: 'cc-row' }, h('strong', null, 'Codex'), h('small', { style: { marginRight: 'auto' } },
          [status(t, s?.status || 'connecting'), s?.model, s?.effort].filter(Boolean).join(' · ')),
        s && !request && ['activity', 'review', ...(!s.threadId ? ['checkout', 'history'] : []), 'settings'].map(key =>
          button(t(key), () => choose(key), { key, 'aria-pressed': tab === key, disabled: busy || (key === 'history' && locked) }))),
        (busy || running || s?.busy || !s && !offline) && h('progress', { 'aria-label': t('running') }),
        issue && h('div', { role: 'alert', className: 'cc-note' }, issue),
        notice && h('div', { role: 'status', className: 'cc-note' }, notice, ' ', button(t('close'), () => notify(''))),
        s && (request || pending || tab && tab !== 'activity' ? h('div', { className: 'cc-body', key: request?.id || pending?.action || tab }, content())
          : (tab === 'activity' || running) && h(Activity, { s, t, locked, inspect, confirm, live: !tab })),
        running && !request && form((data, node) => run('steer', { text: data.get('text') }, () => node.reset()),
          h('div', { className: 'cc-row', style: { padding: '5px 10px' } }, field('text', t('steerHint'), { readOnly: busy }), submit(t('steer'), busy))))
    }

    return {
      inject: ['slots', 'locale', 'remote'],
      async apply(ctx) {
        if (ctx.remote.$host.isLoopback !== true) return
        const codec = { mode: 'strict', typeSymbol: 'JsonValue', create: () => ({ parse: value => value }) }
        await ctx.remote.$mount({ package: id, descriptors: [{
          id: `${id}#codexBackend/rpc`, service: 'codexBackend', namespace: 'codexBackend', method: 'rpc', invocation: { kind: 'direct' },
          parameters: ['sessionId', 'action', 'args'].map(name => ({ name, wire: name, source: 'json', codec })), result: codec,
        }] })
        for (const [i, lang] of ['zh', 'en'].entries()) {
          ctx.effect(() => ctx.locale.register('codexCli', lang, Object.fromEntries(Object.entries(copy).map(([k, v]) => [k, v[i]]))))
        }
        ctx.slots.inject(slot, () => ctx.slots.register({ name: slot, id: 'codex-cli', order: 15, locale: 'codexCli' }, function Dock({ sessionId, useSessions, inputActions, t }) {
          const enabled = useSessions(sessions => isCodex(sessions, sessionId))
          return enabled ? h(Panel, { key: sessionId, sessionId, remote: ctx.remote, inputActions, t }) : null
        }))
      },
    }
  } })
})()
