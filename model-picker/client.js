'use strict'

;(() => {
  const id = '@local/dsh-split-model-picker'
  const slot = 'conversation.input.model'
  const toolbarSlot = 'conversation.input.right'
  const sameModel = (a, b) => !!a && !!b && a.provider === b.provider && a.model === b.model
  const providerRank = id => id === 'deepseek-account' ? 0 : id === 'deepseek-official' ? 1 : 2
  const selection = (provider, model, effort) => ({ provider, model, ...effort === undefined ? {} : { reasoningEffort: effort } })

  function browse(groups, source, current, query, providerName) {
    const ordered = [...groups].filter(group => group.models.length).sort((a, b) => providerRank(a.id) - providerRank(b.id))
    const active = ordered.find(g => g.id === source) ?? ordered.find(g => g.id === current?.provider) ?? ordered[0]
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const searching = terms.length > 0
    const rows = (searching ? ordered : active ? [active] : []).flatMap(group => {
      const provider = { id: group.id, name: providerName(group) }
      return group.models.flatMap(model => {
        const fields = [model.name, model.id, model.description, provider.name, provider.id].map(text => (text ?? '').toLowerCase())
        return terms.every(term => fields.some(field => field.includes(term))) ? [{ provider, model }] : []
      })
    })
    return { ordered, active, searching, rows }
  }

  function effortChoices(provider, reasoning, defaultLabel) {
    if (!reasoning) return []
    const hideOff = provider === 'deepseek-account' || provider === 'deepseek-official'
    return [
      ...reasoning.defaultEffort === undefined ? [{ id: undefined, name: defaultLabel }] : [],
      ...reasoning.efforts.filter(e => !hideOff || e.id !== 'off' || reasoning.defaultEffort === 'off'),
    ]
  }

  function placement(rect, width, height, contentHeight) {
    const edge = 8
    const menuWidth = Math.max(0, Math.min(516, width - edge * 2))
    const left = Math.max(edge, Math.min(rect.right - menuWidth, width - menuWidth - edge))
    const above = Math.max(0, rect.top - edge * 2)
    const below = Math.max(0, height - rect.bottom - edge * 2)
    const up = above >= Math.min(contentHeight, 320) || above >= below
    return { width: menuWidth, left, maxHeight: Math.min(430, up ? above : below),
      top: up ? 'auto' : rect.bottom + edge, bottom: up ? height - rect.top + edge : 'auto' }
  }

  if (typeof window === 'undefined') {
    module.exports = { browse, effortChoices, placement, sameModel, selection }
    return
  }

  window.__ModuleLoader__.load({ id, factory(require) {
    const { createElement: h, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } = require('react')
    const copy = {
      open: ['Choose model', '选择模型'], search: ['Search models or providers…', '搜索模型或来源…'],
      clear: ['Clear search', '清除搜索'], sources: ['Providers', '模型来源'], models: ['Models', '模型'],
      results: ['Search results', '搜索结果'], none: ['No matching models', '没有匹配的模型'],
      empty: ['No models available', '暂无可用模型'], effort: ['Current model’s reasoning effort', '当前模型的推理强度'],
      providerDefault: ['Provider default', '来源默认'], loading: ['Loading models…', '正在加载模型…'],
      saving: ['Saving selection…', '正在保存选择…'], retry: ['Retry', '重试'],
      failed: ['Could not change the selection', '未能切换选择'], original: ['Original picker', '原版选项'],
      back: ['Use two-column picker', '切回双栏'], account: ['DeepSeek Account', 'DeepSeek 账号'],
    }
    const css = `
      .dsh-smp-trigger,.dsh-smp button{font:inherit;color:inherit;cursor:pointer}
      .dsh-smp-trigger{display:flex;align-items:center;gap:5px;min-width:0;max-width:100%;padding:4px 6px;border:0;border-radius:7px;background:transparent;font-size:13px;text-align:left}
      .dsh-smp-trigger:hover,.dsh-smp button:not(.dsh-smp-row):hover{background:var(--dsw-alias-interactive-bg-hover)}
      .dsh-smp-trigger:disabled,.dsh-smp button:disabled{cursor:default;opacity:.6}
      .dsh-smp-trigger:focus-visible,.dsh-smp :focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:-2px}
      .dsh-smp-caption{display:var(--dsh-composer-model-text-display,block);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .dsh-smp-icon{display:var(--dsh-composer-model-icon-display,none);flex:none}
      .dsh-smp-muted{color:var(--dsw-alias-label-secondary)}
      .dsh-smp{position:fixed;z-index:1000;box-sizing:border-box;display:flex;flex-direction:column;overflow:auto;overscroll-behavior:contain;border-radius:12px;color:var(--dsw-alias-label-primary);font-size:13px;line-height:1.4}
      .dsh-smp[data-menu-material]{background:var(--dsw-menu-surface-fill,var(--dsw-specific-menu,var(--dsw-alias-bg-layer-1)));backdrop-filter:var(--dsw-menu-backdrop-filter,none);--dsw-elevation-stroke-color:var(--dsw-alias-border-l1);box-shadow:var(--dsw-elevation-prominent,0 0 0 1px var(--dsw-alias-border-l1))}
      .dsh-smp-search{display:flex;align-items:center;gap:8px;padding:8px 10px;border-bottom:1px solid var(--dsw-alias-border-l1);flex:none}
      .dsh-smp-search input{width:100%;min-width:0;border:0;border-radius:5px;padding:5px 4px;background:transparent;color:inherit;font:inherit}
      .dsh-smp-search input::-webkit-search-cancel-button{display:none}
      .dsh-smp :where(.dsh-smp-row,.dsh-smp-plain){box-sizing:border-box;border:0;border-radius:6px;background:transparent}
      .dsh-smp-grid{display:grid;grid-template-columns:64px minmax(0,1fr);min-height:min(168px,38dvh);flex:1 1 270px;overflow:hidden}
      .dsh-smp-scroll{overflow:auto;overscroll-behavior:contain;padding:7px;min-width:0;scrollbar-width:thin}
      .dsh-smp-sources{border-inline-end:1px solid var(--dsw-alias-border-l1)}
      .dsh-smp-heading{padding:3px 7px 6px;color:var(--dsw-alias-label-secondary);font-size:11px;font-weight:600;overflow-wrap:anywhere}
      .dsh-smp .dsh-smp-row{--dsh-smp-accent:#6577d1;display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;min-height:32px;padding:4px 6px;border:1px solid transparent;text-align:start}
      .dsh-smp .dsh-smp-source{justify-content:center;min-height:42px;margin-block-end:3px;padding:4px;border-radius:9px;text-align:center}
      .dsh-smp .dsh-smp-row:hover:where(:not(:disabled)){border-color:color-mix(in srgb,var(--dsh-smp-accent) 30%,transparent)}
      .dsh-smp .dsh-smp-row:is([aria-pressed=true],[aria-current=true]){border-color:color-mix(in srgb,var(--dsh-smp-accent) 60%,transparent)}
      .dsh-smp-source-mark{display:grid;place-items:center;width:30px;height:30px;border-radius:8px;background:color-mix(in srgb,var(--dsh-smp-accent) 14%,transparent);color:color-mix(in srgb,var(--dsh-smp-accent) 58%,var(--dsw-alias-label-primary));font-size:11px;font-weight:700}
      .dsh-smp-source-mark svg{width:18px;height:18px}
      .dsh-smp-row span{min-width:0;overflow-wrap:anywhere}
      .dsh-smp-row svg{flex:none}
      .dsh-smp-row[aria-current=true]>svg{color:color-mix(in srgb,var(--dsh-smp-accent) 58%,var(--dsw-alias-label-primary))}
      .dsh-smp-row small{display:block;font-size:11px;color:var(--dsw-alias-label-secondary)}
      .dsh-smp-footer{display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:5px;padding:6px 9px;border-top:1px solid var(--dsw-alias-border-l1);flex:none}
      .dsh-smp-footer label{display:flex;align-items:center;flex-wrap:wrap;gap:7px;font-size:12px}
      .dsh-smp-footer select{max-width:100%;font:inherit;padding:3px 4px;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;color:inherit;background:var(--dsw-alias-bg-layer-1)}
      .dsh-smp-plain{padding:4px 7px}
      .dsh-smp-status{padding:6px 9px;color:var(--dsw-alias-label-secondary);overflow-wrap:anywhere}
      .dsh-smp-alert{max-height:88px;overflow:auto;border-top:1px solid var(--dsw-alias-border-l1);flex:none}
    `
    const icon = (path, className) => h('svg', { className, width: 14, height: 14, viewBox: '0 0 16 16', 'aria-hidden': true,
      fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round' }, h('path', { d: path }))
    const sourceIcons = new Map([
      ['deepseek-account', { color: '#4d81ed', path: 'M10.5 5a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM3 14v-1a5 5 0 0 1 10 0v1Z' }],
      ['deepseek-official', { color: '#8764db', path: 'M8 2 13 4v4c0 3-2.2 5-5 6-2.8-1-5-3-5-6V4l5-2Zm-2 6 1.5 1.5 3-3' }],
      ['codex-cli', { color: '#259a8b', path: 'M2 3h12v10H2zM4.5 6l2 2-2 2M8.5 10h3' }],
    ])
    const check = () => icon('m3.5 8 3 3 6-6')
    const button = (text, props, ...children) => h('button', { type: 'button', ...props }, text, ...children)

    function Picker({ locked, directory, available, resolveText, showOriginal, t, useDocumentPortal, useMobile }) {
      const state = useSyncExternalStore(directory.store.subscribe, directory.store.getSnapshot)
      const Portal = useDocumentPortal()
      const mobile = useMobile()
      const menuId = useId()
      const trigger = useRef(null), panel = useRef(null), search = useRef(null), rowList = useRef(null)
      const inFlight = useRef(false), openToken = useRef(0), needsFocus = useRef(false)
      const [open, setOpen] = useState(false), [query, setQuery] = useState(''), [source, setSource] = useState(null)
      const [error, setError] = useState(''), [coords, setCoords] = useState(null)
      const [saving, setSaving] = useState(false)
      const activeModel = state.groups.find(group => group.id === state.current?.provider)?.models.find(model => model.id === state.current.model)
      const providerName = group => group.id === 'deepseek-account' ? t('account') : group.name
      const modelName = activeModel?.name ?? state.current?.model ?? t('open')
      const reasoning = activeModel?.reasoning
      const effort = state.current?.reasoningEffort ?? reasoning?.defaultEffort
      const choices = effortChoices(state.current?.provider, reasoning, t('providerDefault'))
      const effortName = choices.find(e => e.id === effort)?.name ?? state.retainedEffort ?? effort
      const busy = saving || state.pending !== null
      const { ordered, active, searching, rows } = browse(state.groups, source, state.current, query, providerName)
      const close = (focus = false) => {
        openToken.current++
        setOpen(false)
        if (focus) trigger.current?.focus()
      }
      const load = () => { setError(''); void directory.load().catch(() => { /* catalog status supplies the reason */ }) }
      const show = () => {
        openToken.current++
        setCoords(null); setSource(null); setQuery(''); setError('')
        needsFocus.current = true
        setOpen(true); load()
      }

      useLayoutEffect(() => {
        if (!open || !available || !trigger.current || !panel.current) return
        const doc = trigger.current.ownerDocument
        const view = doc.defaultView
        const update = () => {
          if (!trigger.current || !panel.current) return
          const surface = doc.documentElement
          const next = placement(trigger.current.getBoundingClientRect(), surface.clientWidth, surface.clientHeight, panel.current.scrollHeight)
          setCoords(previous => previous && Object.keys(next).every(k => next[k] === previous[k]) ? previous : next)
        }
        const outside = event => {
          if (!trigger.current?.contains(event.target) && !panel.current?.contains(event.target)) close()
        }
        update()
        const observer = new view.ResizeObserver(update)
        observer.observe(trigger.current)
        observer.observe(panel.current)
        view.addEventListener('resize', update)
        doc.addEventListener('scroll', update, true)
        doc.addEventListener('pointerdown', outside, true)
        return () => {
          observer.disconnect(); view.removeEventListener('resize', update)
          doc.removeEventListener('scroll', update, true); doc.removeEventListener('pointerdown', outside, true)
        }
      }, [open, available])

      useLayoutEffect(() => {
        if (!open || !coords || !needsFocus.current) return
        needsFocus.current = false
        ;(mobile ? panel.current : search.current)?.focus()
      }, [open, coords, mobile])

      useLayoutEffect(() => { if (rowList.current) rowList.current.scrollTop = 0 }, [active?.id, query])

      if (!available) return null

      const renderLabel = model => model.badge ? h('span', null, model.name, ' ',
        h('small', { className: 'dsh-smp-muted', style: { display: 'inline' } }, resolveText(model.badge.text))) : model.name
      const currentGroup = state.groups.find(g => g.id === state.current?.provider)
      const submit = async next => {
        if (inFlight.current || locked || busy) return
        if (sameModel(state.current, next) && (state.current.reasoningEffort ?? reasoning?.defaultEffort) === (next.reasoningEffort ?? reasoning?.defaultEffort)) { close(true); return }
        inFlight.current = true; setSaving(true); setError('')
        const token = openToken.current
        try {
          const result = await directory.select(next)
          if (!result.ok) throw new Error(result.error.message)
          if (token === openToken.current) close(true)
        } catch (failure) {
          // Keep feedback visible even if the user dismissed the pending picker.
          setError(`${t('failed')}: ${failure instanceof Error ? failure.message : String(failure)}`)
        } finally { inFlight.current = false; setSaving(false) }
      }
      const choose = ({ provider, model }) => {
        if (sameModel(state.current, selection(provider.id, model.id))) { close(true); return }
        void submit(selection(provider.id, model.id))
      }
      const onKeys = event => {
        if (event.nativeEvent.isComposing || event.defaultPrevented) return
        if (event.key === 'Escape') {
          event.preventDefault(); event.stopPropagation()
          close(true)
          return
        }
        const focusable = Array.from(panel.current.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], [tabindex="0"]'))
          .filter(el => el.getClientRects().length && el.tabIndex >= 0)
        if (event.key === 'Tab') {
          const index = focusable.indexOf(event.target)
          if (index < 0 || (event.shiftKey ? index === 0 : index === focusable.length - 1)) {
            event.preventDefault(); (event.shiftKey ? focusable.at(-1) : focusable[0])?.focus()
          }
          return
        }
        const lane = event.target.dataset?.smpLane
        if (event.target !== search.current && !lane) return
        const crossLane = lane === 'source' && event.key === 'ArrowRight' ? 'model' : lane === 'model' && event.key === 'ArrowLeft' ? 'source' : null
        if (crossLane) {
          const items = focusable.filter(el => el.dataset.smpLane === crossLane)
          const next = items.find(el => el.getAttribute('aria-current') === 'true' || el.getAttribute('aria-pressed') === 'true') ?? items[0]
          if (next) { event.preventDefault(); event.stopPropagation(); next.focus() }
          return
        }
        if (!['ArrowDown', 'ArrowUp', 'Enter'].includes(event.key)) return
        if (lane && event.key === 'Enter') return
        const items = focusable.filter(el => el.dataset.smpLane === (lane ?? 'model'))
        if (event.key === 'Enter' && event.target === search.current) { event.preventDefault(); event.stopPropagation() }
        if (!items.length) return
        event.preventDefault(); event.stopPropagation()
        const index = items.indexOf(event.target)
        if (event.key === 'Enter') { (items.find(el => el.getAttribute('aria-current') === 'true') ?? items[0]).click(); return }
        const delta = event.key === 'ArrowDown' ? 1 : -1
        items[index < 0 ? (delta === 1 ? 0 : items.length - 1) : (index + delta + items.length) % items.length].focus()
      }

      const modelPanel = () => [
        h('div', { className: 'dsh-smp-search', key: 'search' }, icon('M11 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm-1 3 3 3'),
          h('input', { ref: search, type: 'search', autoComplete: 'off', 'aria-label': t('search'), placeholder: t('search'), value: query,
            onChange: e => setQuery(e.target.value) }),
          query && button('×', { className: 'dsh-smp-plain', 'aria-label': t('clear'), onClick: () => { setQuery(''); search.current?.focus() } })),
        h('div', { className: 'dsh-smp-grid', key: 'columns' },
          h('div', { className: 'dsh-smp-scroll dsh-smp-sources', role: 'group', 'aria-label': t('sources') },
            ...ordered.map(group => {
              const name = providerName(group)
              const sourceIcon = sourceIcons.get(group.id)
              const mark = sourceIcon ? icon(sourceIcon.path) : Array.from(name.trim() || group.id).slice(0, 2).join('').toUpperCase()
              return button(h('span', { className: 'dsh-smp-source-mark', 'aria-hidden': true }, mark), {
                key: group.id, className: 'dsh-smp-row dsh-smp-source', 'data-smp-lane': 'source',
                style: sourceIcon && { '--dsh-smp-accent': sourceIcon.color },
                title: name, 'aria-label': name, 'aria-pressed': !searching && group.id === active?.id,
                onClick: () => { setSource(group.id); setQuery('') } })
            })),
          h('div', { className: 'dsh-smp-scroll', ref: rowList, role: 'group', 'aria-label': t(searching ? 'results' : 'models') },
            h('div', { className: 'dsh-smp-heading' }, searching ? t('results') : active ? providerName(active) : t('models')),
            ...rows.map(({ provider, model }) => {
              const selected = sameModel(state.current, selection(provider.id, model.id))
              return button(h('span', null, renderLabel(model), searching && h('small', null, provider.name)), {
                key: JSON.stringify([provider.id, model.id]), className: 'dsh-smp-row', 'data-smp-lane': 'model', 'aria-current': selected,
                style: { '--dsh-smp-accent': sourceIcons.get(provider.id)?.color },
                title: `${model.name} (${provider.name})`, disabled: busy || locked, onClick: () => choose({ provider, model }),
              }, selected && check())
            }), rows.length === 0 && h('div', { className: 'dsh-smp-status', role: 'status' },
              t(state.status === 'loading' ? 'loading' : searching ? 'none' : 'empty')))),
        h('div', { className: 'dsh-smp-footer', key: 'footer' },
          choices.length > 0 && h('label', null, t('effort'), h('select', { value: choices.findIndex(e => e.id === effort), disabled: busy || locked,
            onChange: event => { const next = choices[Number(event.target.value)]; if (next) void submit(selection(state.current.provider, state.current.model, next.id)) } },
            !choices.some(e => e.id === effort) && h('option', { value: -1, disabled: true }, effortName),
            ...choices.map((item, index) => h('option', { key: index, value: index }, item.name)))),
          button(t('original'), { className: 'dsh-smp-plain', style: { marginInlineStart: 'auto' }, disabled: busy, onClick: showOriginal })),
      ]

      const statuses = [error || (state.status === 'error' ? state.error : null),
        ...state.failures.map(failure => `${providerName(failure)}: ${failure.message}`)].filter(Boolean)
      return h('div', null, h('style', null, css),
        button(icon('M3 3h10v10H3zM3 7h10M7 7v6', 'dsh-smp-icon'), { ref: trigger, className: 'dsh-smp-trigger', disabled: locked,
          'aria-haspopup': 'dialog', 'aria-expanded': open, 'aria-controls': open ? menuId : undefined, 'aria-busy': busy,
          'aria-label': `${t('open')}: ${modelName}${effortName ? `, ${effortName}` : ''}`,
          title: currentGroup ? `${modelName} (${providerName(currentGroup)})` : modelName,
          onClick: () => open ? close(true) : show(), onKeyDown: event => {
            if (event.key === 'ArrowDown' && !open) { event.preventDefault(); show() }
          } },
        h('span', { className: 'dsh-smp-caption' }, activeModel ? renderLabel(activeModel) : modelName),
        effortName && h('span', { className: 'dsh-smp-caption dsh-smp-muted' }, effortName), icon(open ? 'm4.5 9.5 3.5-3.5 3.5 3.5' : 'm4.5 6.5 3.5 3.5 3.5-3.5')),
        !open && error && h('span', { className: 'dsh-smp-status', role: 'alert' }, error),
        open && h(Portal, null, h('div', { className: 'dsh-smp', 'data-menu-material': '', ref: panel, id: menuId, tabIndex: -1, role: 'dialog',
          'aria-label': t('open'), onKeyDown: onKeys, style: coords ?? { visibility: 'hidden' } },
          modelPanel(),
          busy && h('div', { className: 'dsh-smp-status', role: 'status' }, t('saving')),
          statuses.length > 0 && h('div', { className: 'dsh-smp-status dsh-smp-alert', role: 'status' }, ...statuses.map((message, i) => h('div', { key: i }, message)),
            (state.failures.length > 0 || !error) && button(t('retry'), { className: 'dsh-smp-plain', disabled: busy, onClick: load })))))
    }

    return {
      inject: ['slots', 'locale', 'modelDirectories', 'sessions'],
      apply(ctx) {
        for (const [i, locale] of ['en', 'zh'].entries()) {
          const dict = Object.fromEntries(Object.entries(copy).map(([key, values]) => [key, values[i]]))
          ctx.effect(() => ctx.locale.register(id, locale, dict))
        }
        let native = false, attach = null
        const listeners = new Set()
        const subscribe = callback => { listeners.add(callback); return () => listeners.delete(callback) }
        const useNative = () => useSyncExternalStore(subscribe, () => native)
        const available = sessionId => {
          const address = ctx.sessions.subagentAddress(sessionId)
          return !address || address.mode === 'continuable'
        }
        const registerPicker = () => ctx.slots.register({
          // SlotCore renders the lowest numeric priority. Do not redeclare
          // the native entry's children; it keeps ownership for instant fallback.
          name: slot, priority: -10, locale: id,
          inject(sessionId) {
            return { directory: ctx.modelDirectories.directoryFor(sessionId), available: available(sessionId),
              resolveText: text => ctx.locale.resolveText(text), showOriginal: () => setNative(true) }
          },
        }, Picker)
        function setNative(next) {
          if (next === native) return
          attach?.(next)
          native = next
          for (const notify of listeners) notify()
        }
        ctx.slots.inject(slot, () => {
          let remove = native ? null : registerPicker()
          attach = next => {
            if (next) { remove?.(); remove = null }
            else if (!remove) remove = registerPicker()
          }
          return () => { attach = null; remove?.() }
        })
        ctx.slots.inject(toolbarSlot, () => ctx.slots.register({
          name: toolbarSlot, id: 'restore-split-model-picker', order: 90, locale: id,
          inject: sessionId => ({ available: available(sessionId) }),
        }, function RestorePicker({ available, t }) {
          const original = useNative()
          return available && original ? h('span', null, h('style', null, css),
            button(t('back'), { className: 'dsh-smp-trigger', onClick: () => setNative(false) })) : null
        }))
      },
    }
  } })
})()
