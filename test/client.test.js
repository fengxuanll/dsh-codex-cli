'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { isCodex, rpc, diffRows, insertComment, modelLoadError } = require('../client')

test('only a codex-cli session mounts the panel', () => {
  const sessions = { byId: {
    a: { projectionValues: { modelSelection: { next: { provider: 'codex-cli' } } } },
    b: { projectionValues: { modelSelection: { next: { provider: 'other' } } } },
  } }
  assert.equal(isCodex(sessions, 'a'), true)
  assert.equal(isCodex(sessions, 'b'), false)
  assert.equal(isCodex(sessions, 'missing'), false)
})

test('RPC is scoped by session and unwraps remote errors', async () => {
  const remote = { codexBackend: { rpc: (...args) => ({ ok: true, value: args }) } }
  assert.deepEqual(await rpc(remote, 's', 'state'), ['s', 'state', {}])
  remote.codexBackend.rpc = () => ({ ok: false, error: { message: 'expired' } })
  await assert.rejects(rpc(remote, 's', 'answer', { id: 'stale' }), /expired/)
})

test('model settings distinguishes old Host, local access and missing CLI without exposing raw errors', () => {
  assert.equal(modelLoadError(Error('Invalid Codex request')), 'modelHostOutdated')
  assert.equal(modelLoadError(Error('Local owner UI required')), 'modelOwnerRequired')
  assert.equal(modelLoadError(Error('找不到 Codex CLI，请安装 @openai/codex')), 'modelCliMissing')
  assert.equal(modelLoadError(Error('unexpected detailed error')), 'loadModelsFailed')
})

test('line comments track source/destination, multiple hunks, quoted paths and header-like content', () => {
  const rows = diffRows([
    'diff --git a/a b/b', '--- a/old file\t', '+++ b/new file\t', '@@ -3,2 +4,3 @@',
    ' context', '--- old', '+++ new', '+added', '\\ No newline at end of file',
    '@@ -20 +23 @@', '-bye', '+hello', 'diff --git a/c b/c', '--- /dev/null',
    '+++ "b/\\344\\270\\255.txt"', '@@ -0,0 +1 @@', '+first', '',
  ].join('\r\n')).filter(r => r.file)
  assert.deepEqual(rows.map(r => [r.file, r.line, r.removed]), [
    ['new file', 4, false], ['old file', 4, true], ['new file', 5, false], ['new file', 6, false],
    ['old file', 20, true], ['new file', 23, false], ['中.txt', 1, false],
  ])
  const actions = {
    captureInsertion: () => ({ start: 1, end: 3, draftRev: 12 }),
    insertText(text, span) {
      assert.equal(text, '\n"old file":4 (Original)\n> --- old\nrestore\n')
      assert.deepEqual(span, { start: 3, end: 3, draftRev: 12 })
      return false
    },
  }
  assert.equal(insertComment(actions, rows[1], 'restore', 'Original'), false)
})
