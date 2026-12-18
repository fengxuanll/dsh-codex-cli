'use strict'

;(() => {
  const id = '@local/dsh-codex-cli'
  const slot = 'conversation.input.dock'
  const quotaSlot = 'conversation.input.right'
  const isCodex = (sessions, sessionId) => sessions.byId[sessionId]?.projectionValues?.modelSelection?.next?.provider === 'codex-cli'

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
    const { createElement: h, useState, useEffect, useId, useRef } = require('react')
    const copy = {
      cancel: ['取消', 'Cancel'], answer: ['提交回答', 'Send answers'], other: ['其他回答', 'Other answer'],
      quota: ['Codex 剩余额度', 'Codex remaining quota'],
      fiveHours: ['5 小时额度', '5-hour limit'], weekly: ['每周额度', 'Weekly limit'],
      hours: ['小时额度', 'h limit'], minutes: ['分钟额度', 'min limit'],
      limit: ['额度', 'Limit'], remaining: ['剩余', 'Remaining'], resets: ['重置', 'Resets'],
      loading: ['正在读取额度…', 'Checking quota…'], unavailable: ['暂时无法获取额度', 'Quota unavailable'],
      stale: ['暂时无法刷新，显示上次读取的额度。', 'Could not refresh. Showing the last known quota.'],
    }
    const css = `
      .cc-question{box-sizing:border-box;margin:0 auto;width:calc(100% - 32px);max-width:800px;max-height:38dvh;overflow:auto;padding:8px 12px;border:1px solid var(--dsw-alias-border-l1);border-radius:12px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-label-primary);overflow-wrap:anywhere}
      .cc-question .cc-stack{display:grid;gap:8px}
      .cc-question .cc-row{display:flex;flex-wrap:wrap;align-items:center;gap:5px}
      .cc-question button,.cc-question input:not([type=radio]){font:inherit;color:inherit;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:4px 8px}
    `
    const quotaCss = `
      .cc-quota-button{white-space:nowrap;border:0;border-radius:6px;padding:4px 7px;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);font:inherit;font-size:12px;font-weight:600;font-variant-numeric:tabular-nums;cursor:pointer}
      .cc-quota-button:hover,.cc-quota-button:focus-visible{color:var(--dsw-alias-label-primary)}
      .cc-quota-button:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .cc-quota-popup{position:fixed;inset:auto;margin:0;max-width:calc(100vw - 16px);box-sizing:border-box;padding:0 10px;border:1px solid var(--dsw-alias-border-l1);border-radius:8px;background:var(--dsw-alias-bg-overlay,var(--dsw-alias-bg-layer-1));color:var(--dsw-alias-label-primary);font:inherit;font-size:12px;font-variant-numeric:tabular-nums}
      .cc-quota-row{display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;padding:8px 0}
      .cc-quota-row + .cc-quota-row{border-top:1px solid var(--dsw-alias-border-l1)}
      .cc-quota-reset{color:var(--dsw-alias-label-secondary)}
    `
    const button = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label)
    const field = (name, label, props) => h('input', { name, placeholder: label, 'aria-label': label, required: true, ...props })
    const submit = (label, disabled) => h('button', { type: 'submit', disabled }, label)
    const form = (fn, ...children) => h('form', { className: 'cc-stack', onSubmit(event) {
      event.preventDefault(); event.stopPropagation(); fn(new FormData(event.currentTarget))
    } }, ...children)

    function Request({ req, t, run, busy }) {
      const [choices, choose] = useState({})
      const { params, id } = req
      const answer = (decision, answers) => run('answer', { id, decision, ...(answers && { answers }) })
      const cancel = button(t('cancel'), () => answer('cancel'), { disabled: busy })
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

    function Panel({ sessionId, remote, t }) {
      const [request, setRequest] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const [refresh, update] = useState(0)
      useEffect(() => {
        let stopped = false, timer, revision
        async function poll() {
          let delay = 1200
          try {
            const state = await rpc(remote, sessionId, 'state', revision ? { revision } : {})
            if (stopped) return
            if (state) {
              revision = state.revision
              setRequest(state.requests[0] ?? null)
            }
          } catch { delay = 4000 }
          if (!stopped) timer = setTimeout(poll, delay)
        }
        poll()
        return () => { stopped = true; clearTimeout(timer) }
      }, [sessionId, refresh])

      async function run(action, args) {
        if (busy) return
        setBusy(true); setError('')
        try { await rpc(remote, sessionId, action, args); setRequest(current => current?.id === args.id ? null : current) }
        catch (e) { setError(e.message) }
        finally { setBusy(false); update(x => x + 1) }
      }

      if (!request) return null
      return h('section', { className: 'cc-question', 'aria-label': 'Codex CLI' }, h('style', null, css),
        error && h('div', { role: 'alert' }, error), h(Request, { key: request.id, req: request, t, run, busy }))
    }

    function Quota({ sessionId, remote, t }) {
      const [{ windows, status }, setQuota] = useState({ windows: [], status: 'loading' })
      const popup = useRef(null)
      const popupId = useId()
      useEffect(() => {
        let stopped = false, timer
        async function poll() {
          let delay = 60000
          try {
            const result = await rpc(remote, sessionId, 'limits')
            const windows = result.windows.filter(window => Number.isFinite(window.usedPercent))
              .sort((a, b) => (a.windowDurationMins || Infinity) - (b.windowDurationMins || Infinity))
            if (!stopped) setQuota({ windows, status: windows.length ? 'ready' : 'unavailable' })
          } catch {
            if (!stopped) setQuota(previous => ({ ...previous, status: previous.windows.length ? 'stale' : 'unavailable' }))
            delay = 15000
          }
          if (!stopped) timer = setTimeout(poll, delay)
        }
        poll()
        return () => { stopped = true; clearTimeout(timer) }
      }, [remote, sessionId])

      const percent = ({ usedPercent }) => `${Math.round(Math.max(0, Math.min(100, 100 - usedPercent)))}%`
      const short = windows.find(window => window.windowDurationMins === 300) ?? windows[0]
      const minutes = short?.windowDurationMins
      const period = minutes === 10080 ? '7d' : minutes > 0 && minutes % 60 === 0 ? `${minutes / 60}h` : minutes > 0 ? `${minutes}m` : ''
      const label = mins => {
        if (mins === 300) return t('fiveHours')
        if (mins === 10080) return t('weekly')
        if (mins > 0 && mins % 60 === 0) return `${mins / 60} ${t('hours')}`
        return mins > 0 ? `${mins} ${t('minutes')}` : t('limit')
      }
      function toggle(event) {
        const panel = popup.current
        if (panel.matches(':popover-open')) panel.hidePopover()
        else {
          panel.showPopover()
          const anchor = event.currentTarget.getBoundingClientRect()
          const root = panel.ownerDocument.documentElement
          panel.style.left = `${Math.max(8, Math.min(anchor.left, root.clientWidth - panel.offsetWidth - 8))}px`
          panel.style.bottom = `${root.clientHeight - anchor.top + 8}px`
          panel.style.maxHeight = `${Math.max(0, anchor.top - 16)}px`
        }
      }
      const formatReset = new Intl.DateTimeFormat(undefined, { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
      return h('div', null, h('style', null, quotaCss),
        button(short ? [period, percent(short)].filter(Boolean).join(' ') : `${t('limit')} ${status === 'loading' ? '…' : '—'}`, toggle, {
          className: 'cc-quota-button', 'aria-label': short ? `${t('quota')}, ${label(minutes)} ${percent(short)}` : t('quota'), 'aria-controls': popupId,
          'aria-expanded': false,
        }),
        h('div', {
          className: 'cc-quota-popup', id: popupId, popover: 'auto', ref: popup,
          onToggle(event) {
            event.currentTarget.previousElementSibling.setAttribute('aria-expanded', String(event.newState === 'open'))
          },
        }, status !== 'ready' && h('div', { className: 'cc-quota-row cc-quota-reset', role: 'status' }, t(status)), windows.map((window, i) => {
          const reset = new Date(window.resetsAt * 1000)
          return h('div', { className: 'cc-quota-row', key: i },
            h('strong', null, label(window.windowDurationMins)),
            h('span', null, t('remaining'), ' ', h('strong', null, percent(window))),
            Number.isFinite(window.resetsAt) && !Number.isNaN(reset.getTime()) &&
              h('span', { className: 'cc-quota-reset' }, t('resets'), ' ', formatReset.format(reset)))
        })))
    }

    return {
      inject: ['slots', 'locale', 'remote'],
      async apply(ctx) {
        if (ctx.remote.$host.isLoopback !== true) return
        const codec = { mode: 'strict', typeSymbol: 'JsonValue', create: () => ({ parse: value => value }) }
        const unmount = await ctx.remote.$mount({ package: id, descriptors: [{
          id: `${id}#codexBackend/rpc`, service: 'codexBackend', namespace: 'codexBackend', method: 'rpc', invocation: { kind: 'direct' },
          parameters: ['sessionId', 'action', 'args'].map(name => ({ name, wire: name, source: 'json', codec })), result: codec,
        }] })
        ctx.effect(() => {
          // The OAuth subscription provider has a separate composer badge. Hide only its popover footer.
          const style = document.createElement('style')
          style.textContent = 'section.codexQuotaPopover > button.codexQuotaSettingsLink{display:none}'
          document.head.append(style)
          return () => style.remove()
        })
        for (const [i, lang] of ['zh', 'en'].entries()) {
          ctx.effect(() => ctx.locale.register('codexCli', lang, Object.fromEntries(Object.entries(copy).map(([k, v]) => [k, v[i]]))))
        }
        const dock = ctx.inject(['remote.codexBackend'], scope => {
          scope.slots.inject(slot, () => scope.slots.register({ name: slot, id: 'codex-cli', order: 15, locale: 'codexCli' }, function Dock({ sessionId, useSessions, t }) {
            const enabled = useSessions(sessions => isCodex(sessions, sessionId))
            return enabled ? h(Panel, { key: sessionId, sessionId, remote: scope.remote, t }) : null
          }))
          scope.slots.inject(quotaSlot, () => scope.slots.register({
            name: quotaSlot, id: 'codex-cli-quota', order: 100, locale: 'codexCli',
            inject: sessionId => ({ sessionId }),
          }, function QuotaControl({ sessionId, useSessions, t }) {
            const enabled = useSessions(sessions => isCodex(sessions, sessionId))
            return enabled ? h(Quota, { key: sessionId, sessionId, remote: scope.remote, t }) : null
          }))
        })
        return async () => {
          await dock.dispose()
          await unmount()
        }
      },
    }
  } })
})()
