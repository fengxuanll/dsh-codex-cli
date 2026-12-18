'use strict'

const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { mkdtemp, realpath, rm } = require('node:fs/promises')
const { tmpdir } = require('node:os')
const path = require('node:path')

const exec = promisify(execFile)
async function git(cwd, args, env = {}, input) {
  // Automatic snapshots and previews must not run repository-provided hooks.
  if (args[0] !== 'push' && args[0] !== 'commit') {
    args = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args]
  }
  const pending = exec('git', args, {
    cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, encoding: 'buffer',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C', ...env },
  })
  // Git can close stdin early on a rejected patch; report its stderr instead of EPIPE.
  pending.child.stdin.on('error', () => {}).end(input)
  try {
    return (await pending).stdout
  } catch (err) {
    if (err.stderr?.length) err.message = err.stderr.toString().trim()
    throw err
  }
}

async function rootOf(cwd) {
  return path.normalize((await git(cwd, ['rev-parse', '--show-toplevel'])).toString().replace(/\r?\n$/, ''))
}

async function worktree(cwd, branch) {
  if (typeof branch !== 'string' || !/^[\w][\w./-]*$/.test(branch)) throw Error('Invalid branch')
  await git(cwd, ['check-ref-format', '--branch', branch])
  const root = await rootOf(cwd)
  const dest = `${root}-${branch.replaceAll('/', '-')}`
  await git(root, ['worktree', 'add', '-b', branch, '--', dest, 'HEAD'])
  return dest
}

async function snapshot(cwd) {
  let root
  try {
    root = await rootOf(cwd)
  } catch (err) {
    if (err.code === 'ENOENT' || err.message.includes('not a git repository')) return null
    throw err
  }
  if (await realpath(cwd) !== await realpath(root)) return null
  const head = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD']).catch(err => {
    if (err.code !== 1) throw err
    return ''
  })
  const index = (await git(root, ['write-tree'])).toString().trim()
  const tree = await capture(root, index, ['.'])
  return tree ? { root, head: head.toString().trim(), index, tree } : null
}

async function capture(root, index, paths) {
  // `add` runs clean filters even with hooks disabled. Never run repository-supplied commands for a snapshot.
  const filters = await git(root, ['config', '--show-scope', '--name-only', '--get-regexp', '^filter\\..*\\.(clean|process)$']).catch(err => {
    if (err.code !== 1) throw err
    return ''
  })
  if (/^(local|worktree)\s/m.test(filters)) return null
  const dir = await mkdtemp(path.join(tmpdir(), 'codex-index-'))
  const env = { GIT_INDEX_FILE: path.join(dir, 'index') }
  try {
    await git(root, ['read-tree', index], env)
    await git(root, ['--literal-pathspecs', 'add', '-A', '--', ...paths], env)
    return (await git(root, ['write-tree'], env)).toString().trim()
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function patch(cwd, before, after, field, binary) {
  const root = await rootOf(cwd)
  for (const snap of [before, after]) {
    if (snap?.root !== root || typeof snap[field] !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(snap[field])) {
      throw Error('Invalid snapshot for this worktree')
    }
  }
  return git(root, ['diff', '--no-ext-diff', '--no-textconv', '--no-color', '--src-prefix=a/', '--dst-prefix=b/',
    ...(binary ? ['--binary', '--no-renames'] : []), before[field], after[field], '--'])
}

async function diff(cwd, before, after) {
  return (await patch(cwd, before, after, 'tree', false)).toString()
}

async function restore(cwd, before, after, confirm = false) {
  if (confirm !== true) {
    const preview = await diff(cwd, after, before)
    const staged = before.index !== after.index ? (await patch(cwd, after, before, 'index', false)).toString() : ''
    return preview + (staged ? `\nStaged changes to restore:\n${staged}` : '')
  }
  const now = await snapshot(cwd)
  if (!now || before?.root !== now.root || after?.root !== now.root || before.head !== after.head ||
      ['head', 'index', 'tree'].some(k => now[k] !== after[k])) {
    throw Error('HEAD, index or working tree changed; refusing to overwrite later changes')
  }
  const changes = []
  for (const field of ['tree', 'index']) {
    if (before[field] === after[field]) continue
    const data = await patch(cwd, after, before, field, true)
    const args = ['apply', '--whitespace=nowarn', ...(field === 'index' ? ['--cached'] : [])]
    await git(now.root, [...args, '--check'], {}, data)
    changes.push({ args, data })
  }
  for (const { args, data } of changes) await git(now.root, args, {}, data)
  return 'Restored snapshot'
}

async function commit(cwd, message, confirm = false, paths = []) {
  if (typeof message !== 'string' || !message.trim() || message.includes('\0')) throw Error('Commit message required')
  if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string' || /[\\:\x00-\x1f]/.test(p) ||
      p.split('/').some(part => !part || part === '.' || part === '..'))) throw Error('Expected repository-relative file paths')
  const root = await rootOf(cwd)
  const args = ['--literal-pathspecs']
  if (paths.length) {
    const files = await git(root, [...args, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths])
    const names = new Set(files.toString().split('\0').filter(Boolean))
    if (names.size !== new Set(paths).size || !paths.every(p => names.has(p))) throw Error('Specify individual tracked or non-ignored files')
  }
  if (confirm !== true) {
    const index = (await git(root, ['write-tree'])).toString().trim()
    const tree = paths.length ? await capture(root, index, paths) : index
    if (!tree) throw Error('Cannot preview local Git filters; stage files manually')
    const scope = paths.length ? `Stage and commit only: ${JSON.stringify(paths)}` :
      `Commit staged files only:\n${await git(root, ['diff', '--no-ext-diff', '--no-textconv', '--cached', '--stat', '--'])}`
    return `${scope}\nSelection fingerprint: ${tree}\nMessage: ${message}`
  }
  if (paths.length) await git(root, [...args, 'add', '--', ...paths])
  return (await git(root, ['commit', '-m', message, ...(paths.length ? ['--only', '--', ...paths] : [])], { GIT_LITERAL_PATHSPECS: '1' })).toString()
}

async function pr(cwd, confirm = false) {
  const ref = (await git(cwd, ['symbolic-ref', 'HEAD'])).toString().trim()
  if (!ref.startsWith('refs/heads/')) throw Error('Check out a local branch first')
  const branch = ref.slice('refs/heads/'.length)
  const head = (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).toString().trim()
  const target = (await git(cwd, ['remote', 'get-url', '--push', '--all', 'origin'])).toString().trim()
  if (/[\r\n]/.test(target)) throw Error('Expected one push URL for origin')
  const args = ['pr', 'create', '--fill', `--head=${branch}`]
  if (confirm !== true) return `Push branch ${branch} (${head}) to origin (${target.replace(/:\/\/[^/]*@/, '://')}) then gh ${args.join(' ')}`
  const options = { cwd, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1' } }
  await exec('gh', ['auth', 'status', '--active'], options)
  await git(cwd, ['push', '--no-follow-tags', 'origin', `${head}:${ref}`])
  return (await exec('gh', args, options)).stdout
}

module.exports = { worktree, snapshot, diff, restore, commit, pr }
