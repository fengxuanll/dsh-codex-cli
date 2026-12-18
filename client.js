'use strict'

;(() => {
  const id = '@local/dsh-codex-cli'
  const slot = 'conversation.input.dock'
  const quotaSlot = 'conversation.input.right'
  const modelsSlot = 'settings.models.footer'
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

  function modelLoadError(error) {
    const message = error?.message
    if (message === 'Invalid Codex request') return 'modelHostOutdated'
    if (message === 'Local owner UI required') return 'modelOwnerRequired'
    if (message?.startsWith('找不到 Codex CLI')) return 'modelCliMissing'
    return 'loadModelsFailed'
  }

  if (typeof window === 'undefined') {
    module.exports = { diffRows, insertComment, isCodex, rpc, modelLoadError }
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
      manageModels: ['Codex CLI 模型', 'Codex CLI models'],
      visibilityHint: ['自定义模型选择器里的 Codex CLI 模型。', 'Customize which Codex CLI models appear in the picker.'],
      visibilityWarning: ['隐藏模型不会改动已有会话。', 'Hiding models does not change existing sessions.'],
      noneVisible: ['保存后，选择器将不再提供任何 Codex CLI 模型。你可以在这里恢复显示。', 'Saving will remove all Codex CLI models from the picker. You can restore them here.'],
      showInPicker: ['在模型选择器中显示', 'Show in model picker'],
      modelCount: ['已显示 {shown} / {total}', '{shown} of {total} shown'],
      draftModelCount: ['将显示 {shown} / {total}', '{shown} of {total} to show'],
      manage: ['管理显示', 'Manage visibility'], close: ['收起', 'Collapse'],
      loadingModels: ['正在读取模型…', 'Loading models…'], retry: ['重试', 'Retry'],
      showAll: ['全部显示', 'Show all'], save: ['保存更改', 'Save changes'], saving: ['正在保存…', 'Saving…'], saved: ['已保存', 'Saved'],
      loadModelsFailed: ['无法读取 Codex CLI 模型。', 'Could not load Codex CLI models.'],
      modelHostOutdated: ['页面已更新，但 Codex CLI 插件后端尚未加载新版。请重启 DeepSeek Harness 后重试。', 'This page is up to date, but the Codex CLI plugin backend has not loaded the update. Restart DeepSeek Harness and retry.'],
      modelOwnerRequired: ['请在本机 DeepSeek Harness 客户端中管理模型显示。', 'Manage model visibility from the local DeepSeek Harness app.'],
      modelCliMissing: ['找不到 Codex CLI。请确认已安装，或在插件配置中指定 codex.exe 的绝对路径。', 'Codex CLI was not found. Check that it is installed, or set the absolute path to codex.exe in the plugin configuration.'],
      saveModelsFailed: ['无法保存。请重试，或取消后重新打开以刷新模型列表。', 'Could not save. Try again, or cancel and reopen to reload the models.'],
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
    const modelsCss = `
      .cc-models{--cc-stroke:var(--dsw-alias-settings-card-stroke);--cc-muted:var(--dsw-alias-label-secondary);margin-block:12px;border:1px solid var(--cc-stroke);border-radius:14px;background:var(--dsw-alias-settings-card-fill);color:var(--dsw-alias-label-primary);line-height:1.5}
      .cc-models h3,.cc-models p{margin:0}.cc-models h3{font-size:15px;font-weight:650;line-height:1.35}
      .cc-models .cc-model-header,.cc-models .cc-model-bar,.cc-models .cc-model-footer{display:flex;justify-content:space-between;align-items:center;gap:8px 16px;flex-wrap:wrap}
      .cc-models .cc-model-header{padding:16px}.cc-models .cc-model-title{display:flex;align-items:center;gap:12px;min-width:0}
      .cc-models .cc-model-mark{display:grid;place-items:center;width:36px;height:36px;flex:none;border:1px solid var(--dsw-alias-border-l3);border-radius:9px;background:var(--dsw-alias-bg-layer-1);color:var(--dsw-alias-brand-primary)}
      .cc-models .cc-model-subtitle,.cc-models .cc-model-note{font-size:12px;color:var(--cc-muted)}
      .cc-models .cc-model-subtitle{margin-top:3px}
      .cc-models .cc-model-details{border-top:1px solid var(--cc-stroke);padding:12px 16px 14px}
      .cc-models .cc-model-bar{padding-bottom:8px;font-size:13px}
      .cc-models .cc-model-count{padding:2px 8px;border:1px solid var(--dsw-alias-border-l3);border-radius:999px;color:var(--cc-muted);font-size:12px;font-variant-numeric:tabular-nums}
      .cc-models .cc-model-list{margin:0;padding:0;min-width:0;border:1px solid var(--cc-stroke);border-radius:9px;background:var(--dsw-alias-bg-layer-1)}
      .cc-models .cc-model-row{box-sizing:border-box;display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;min-height:42px;padding:7px 12px;font-size:13px;cursor:pointer;overflow-wrap:anywhere}
      .cc-models .cc-model-row + .cc-model-row{border-top:1px solid var(--cc-stroke)}
      .cc-models .cc-model-row:first-child{border-radius:8px 8px 0 0}.cc-models .cc-model-row:last-child{border-radius:0 0 8px 8px}.cc-models .cc-model-row:only-child{border-radius:8px}
      .cc-models .cc-model-row:hover,.cc-models .cc-model-row:focus-within{background:var(--dsw-alias-interactive-bg-hover)}
      .cc-models .cc-model-row strong{font-weight:550}.cc-models .cc-model-row small{display:block;color:var(--cc-muted);font-size:11px}
      .cc-models input{margin:0;width:16px;height:16px;accent-color:var(--dsw-alias-brand-primary);cursor:inherit}
      .cc-models button{display:inline-flex;align-items:center;justify-content:center;gap:6px;min-height:32px;padding:4px 10px;border:1px solid var(--dsw-alias-border-l3);border-radius:7px;background:transparent;color:inherit;font:inherit;font-size:12px;font-weight:550}
      .cc-models button:not(:disabled){cursor:pointer}.cc-models button:disabled{opacity:.5}
      .cc-models button:not(:disabled):hover{background:var(--dsw-alias-interactive-bg-hover)}
      .cc-models .cc-model-quiet{border-color:transparent;color:var(--cc-muted)}
      .cc-models .cc-model-save{border-color:transparent;background:var(--dsw-alias-button-primary-fill);color:var(--dsw-alias-label-primary-foreground)}
      .cc-models .cc-model-save:not(:disabled):hover{background:var(--dsw-alias-button-primary-hover)}
      .cc-models button:focus-visible,.cc-models input:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
      .cc-models .cc-model-note{margin-top:9px}.cc-models .cc-model-warn{color:var(--dsw-alias-state-warn-label)}
      .cc-models .cc-model-footer{margin-top:12px}.cc-models .cc-model-actions{display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin-inline-start:auto}
      .cc-models .cc-model-status:not(:empty){margin-block:4px 8px;color:var(--cc-muted);font-size:12px}
      .cc-models .cc-model-error{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px 16px;padding:8px 10px;border-inline-start:2px solid var(--dsw-alias-state-error-primary);background:var(--dsw-alias-bg-layer-1);font-size:13px}
    `
    const button = (label, onClick, props) => h('button', { type: 'button', onClick, ...props }, label)
    const field = (name, label, props) => h('input', { name, placeholder: label, 'aria-label': label, required: true, ...props })
    const submit = (label, disabled) => h('button', { type: 'submit', disabled }, label)
    const form = (fn, ...children) => h('form', { className: 'cc-stack', onSubmit(event) {
      event.preventDefault(); event.stopPropagation(); fn(new FormData(event.currentTarget))
    } }, ...children)

    const modelGlyph = (path, size) => h('svg', { width: size, height: size, viewBox: '0 0 24 24',
      'aria-hidden': true, fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
    }, h('path', { d: path }))

    function ModelVisibility({ remote, t }) {
      const detailsId = useId()
      const trigger = useRef(null)
      const [open, setOpen] = useState(false)
      const [state, setState] = useState('idle')
      const [models, setModels] = useState(null)
      const [draft, setDraft] = useState(new Map())
      const [error, setError] = useState('')
      const busy = state === 'loading' || state === 'saving'
      const shown = models?.filter(model => draft.get(model.id) ?? model.visible).length
      const changes = models?.flatMap(({ id, visible }) => !draft.has(id) || draft.get(id) === visible
        ? [] : [{ id, visible: draft.get(id) }]) ?? []

      async function load() {
        setState('loading'); setError('')
        try { setModels(await rpc(remote, '', 'listModelVisibility')); setDraft(new Map()) }
        catch (error) { setError(modelLoadError(error)) }
        finally { setState('idle') }
      }
      function close() {
        setOpen(false); setDraft(new Map()); setError(''); setState('idle')
        trigger.current?.focus()
      }
      async function save() {
        if (busy || !changes.length) return
        setState('saving'); setError('')
        try {
          setModels(await rpc(remote, '', 'saveModelVisibility', { changes }))
          setDraft(new Map()); setState('saved')
        } catch { setError('saveModelsFailed'); setState('idle') }
      }

      const count = models && t(changes.length ? 'draftModelCount' : 'modelCount', { shown, total: models.length })
      const rows = models?.map(model => h('label', { key: model.id, className: 'cc-model-row' },
        h('span', null, h('strong', null, model.name), model.name !== model.id && h('small', null, model.id)),
        h('input', { type: 'checkbox', checked: draft.get(model.id) ?? model.visible,
          onChange(event) {
            const checked = event.currentTarget.checked
            setState('idle'); setDraft(previous => new Map(previous).set(model.id, checked))
          },
        })))

      return h('section', { className: 'cc-models', 'aria-label': t('manageModels') }, h('style', null, modelsCss),
        h('div', { className: 'cc-model-header' },
          h('div', { className: 'cc-model-title' },
            h('span', { className: 'cc-model-mark' }, modelGlyph('M5 7l5 5-5 5M13 17h6', 19)),
            h('div', null, h('h3', null, t('manageModels')), h('p', { className: 'cc-model-subtitle' }, !open && count ? count : t('visibilityHint')))),
          h('button', { type: 'button', ref: trigger, disabled: busy, 'aria-expanded': open, 'aria-controls': detailsId,
            onClick() {
              if (open) close()
              else { setOpen(true); setModels(null); void load() }
            },
          }, t(open ? 'close' : 'manage'), modelGlyph(open ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6', 12))),
        h('div', { className: 'cc-model-details', id: detailsId, hidden: !open }, open && [
          h('div', { key: 'status', role: 'status', className: 'cc-model-status' },
            state === 'loading' ? t('loadingModels') : state === 'saving' ? t('saving') : state === 'saved' ? t('saved') : null),
          error && h('div', { key: 'error', className: 'cc-model-error' }, h('p', { role: 'alert' }, t(error)),
            !models && button(t('retry'), load, { disabled: busy })),
          models && h('div', { key: 'models' },
            h('div', { className: 'cc-model-bar' }, h('strong', { id: `${detailsId}-label` }, t('showInPicker')),
              h('span', { className: 'cc-model-count' }, count)),
            h('fieldset', { className: 'cc-model-list', disabled: busy, 'aria-labelledby': `${detailsId}-label` }, rows),
            shown === 0 && changes.length > 0 && h('p', { className: 'cc-model-note cc-model-warn' }, t('noneVisible')),
            h('p', { className: 'cc-model-note' }, t('visibilityWarning')),
            h('div', { className: 'cc-model-footer' },
              button(t('showAll'), () => { setState('idle'); setDraft(new Map(models.map(({ id }) => [id, true]))) }, {
                className: 'cc-model-quiet', disabled: busy || shown === models.length,
              }),
              h('div', { className: 'cc-model-actions' },
                button(t('cancel'), close, { className: 'cc-model-quiet', disabled: busy }),
                button(t('save'), save, { className: 'cc-model-save', disabled: busy || !changes.length })))),
        ]))
    }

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
          scope.slots.inject(modelsSlot, () => scope.slots.register({
            name: modelsSlot, id: 'codex-cli-model-visibility', locale: 'codexCli',
          }, function ModelsSettings({ t }) {
            return h(ModelVisibility, { remote: scope.remote, t })
          }))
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
