const { test } = require('node:test')
const assert = require('node:assert/strict')
const { browse, effortChoices, placement, sameModel, selection } = require('../client.js')

const groups = [
  { id: 'codex-cli', name: 'Codex CLI', models: [{ id: 'sol', name: 'GPT-Sol' }, { id: 'astra', name: 'GPT-Astra' }] },
  { id: 'subscription', name: 'ChatGPT subscription', models: [{ id: 'sol', name: 'GPT-Sol' }] },
  { id: 'deepseek-account', name: 'DeepSeek Account', models: [{ id: 'pro', name: 'DeepSeek Pro', description: 'Vision' }] },
  { id: 'hidden', name: 'Hidden', models: [] },
]
const name = group => group.name
const current = selection('subscription', 'sol', 'high')

test('opens on the current provider and switches to the explicit provider', () => {
  const initial = browse(groups, null, current, '', name)
  assert.deepEqual(initial.ordered.map(g => g.id), ['deepseek-account', 'codex-cli', 'subscription'])
  assert.deepEqual(initial.rows.map(r => r.provider.id), ['subscription'])
  const switched = browse(groups, 'codex-cli', current, '  ', name)
  assert.deepEqual(switched.rows.map(r => r.model.id), ['sol', 'astra'])
  assert.equal(browse(groups, 'missing', current, '', name).active.id, 'subscription')
})

test('search spans providers, distinguishes duplicate names and matches combined terms', () => {
  const search = query => browse(groups, 'deepseek-account', current, query, name).rows
  assert.deepEqual(search('GPT-SOL').map(r => r.provider.id), ['codex-cli', 'subscription'])
  assert.deepEqual(search('Codex sol').map(r => r.provider.id), ['codex-cli'])
  assert.deepEqual(search('vision').map(r => r.model.id), ['pro'])
  assert.deepEqual(search('does not exist'), [])
})

test('uses the full route as identity and omits provider-default effort in requests', () => {
  assert.equal(sameModel(current, selection('subscription', 'sol')), true)
  assert.equal(sameModel(current, selection('codex-cli', 'sol')), false)
  assert.deepEqual(selection('subscription', 'sol'), { provider: 'subscription', model: 'sol' })
  assert.equal(current.reasoningEffort, 'high')
})

test('keeps adapter effort choices and the native DeepSeek off policy', () => {
  const reasoning = { efforts: [{ id: 'off', name: 'Off' }, { id: 'high', name: 'High' }] }
  assert.deepEqual(effortChoices('deepseek-account', reasoning, 'Default').map(e => e.id), [undefined, 'high'])
  assert.deepEqual(effortChoices('deepseek-official', { ...reasoning, defaultEffort: 'off' }, 'Default').map(e => e.id), ['off', 'high'])
  assert.deepEqual(effortChoices('subscription', reasoning, 'Default').map(e => e.id), [undefined, 'off', 'high'])
})

test('clamps the popover on narrow screens and flips when space above is insufficient', () => {
  assert.deepEqual(placement({ right: 300, top: 540, bottom: 572 }, 320, 600, 370),
    { width: 304, left: 8, maxHeight: 430, top: 'auto', bottom: 68 })
  assert.deepEqual(placement({ right: 850, top: 45, bottom: 75 }, 900, 440, 370),
    { width: 516, left: 334, maxHeight: 349, top: 83, bottom: 'auto' })
})
