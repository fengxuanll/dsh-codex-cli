'use strict'

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomUUID } = require('node:crypto')
const { createInterface } = require('node:readline')

const windows = process.platform === 'win32'

// Don't run shell shims or search the user's project for an executable.
function findCli(cli) {
  const dirs = (process.env.PATH || '').split(path.delimiter).filter(dir => path.isAbsolute(dir))
  if (windows && process.env.APPDATA) dirs.push(path.join(process.env.APPDATA, 'npm'))
  if (cli && !/^codex(?:\.exe)?$/i.test(cli)) {
    if (!path.isAbsolute(cli)) throw Error('请指定 Codex CLI 的绝对路径')
    if (!windows || /\.exe$/i.test(cli)) return cli
    if (!/^codex\.(cmd|ps1)$/i.test(path.basename(cli))) throw Error('请选择 codex.exe')
    dirs.splice(0, dirs.length, path.dirname(cli))
  }
  for (const dir of dirs) {
    const candidates = [path.join(dir, windows ? 'codex.exe' : 'codex')]
    if (windows) {
      const pkg = path.join(dir, 'node_modules', '@openai', 'codex')
      const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64'
      for (const root of [path.join(pkg, 'node_modules', '@openai', `codex-win32-${process.arch}`), pkg]) {
        for (const sub of ['bin', 'codex']) candidates.push(path.join(root, 'vendor', `${arch}-pc-windows-msvc`, sub, 'codex.exe'))
      }
    }
    for (const file of candidates) if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return file
  }
  throw Error('找不到 Codex CLI，请安装 @openai/codex 或指定可执行文件绝对路径')
}

function verify(result, cwd) {
  const s = result?.sandbox
  if (!path.isAbsolute(result?.cwd || '') || path.relative(cwd, result.cwd) ||
      result.approvalPolicy !== 'on-request' || result.approvalsReviewer !== 'user' ||
      s?.type !== 'workspaceWrite' || s.networkAccess !== false ||
      s.excludeTmpdirEnvVar !== true || s.excludeSlashTmp !== true ||
      !Array.isArray(s.writableRoots) || s.writableRoots.some(root => !path.isAbsolute(root) || path.relative(cwd, root))) {
    throw Error('Codex 返回的目录、审批或沙箱策略不符合限制，已阻止执行')
  }
  return true
}

async function checkWindowsSandbox(call, cwd) {
  const probe = path.join(os.tmpdir(), `codex-probe-${randomUUID()}`)
  const relative = path.relative(cwd, probe)
  if (!relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
    throw Error('临时目录在工作区内，无法验证 Windows 沙箱，请选择更小的工作区')
  }
  fs.writeFileSync(probe, '', { flag: 'wx' })
  try {
    const { exitCode, stdout } = await call('command/exec', {
      cwd, timeoutMs: 10000, env: { DSH_WRITE_PROBE: probe },
      command: [path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-NonInteractive', '-Command',
        `try { Add-Content -LiteralPath $env:DSH_WRITE_PROBE -Value '' -NoNewline -ErrorAction Stop } catch [UnauthorizedAccessException] { 'blocked' }`],
    })
    if (exitCode !== 0 || stdout.trim() !== 'blocked') throw Error('Windows 沙箱未能确认工作区外写入受限，已阻止执行')
  } finally {
    fs.unlinkSync(probe)
  }
}

async function connect({ cwd, cli, signal, onEvent = () => {}, onRequest, onClose = () => {} }, quotaOnly = false) {
  signal?.throwIfAborted()
  cli = findCli(cli)
  const overrides = [
    'sandbox_mode="workspace-write"', 'approval_policy="on-request"', 'approvals_reviewer="user"',
    'sandbox_workspace_write.writable_roots=[]', 'sandbox_workspace_write.network_access=false',
    'sandbox_workspace_write.exclude_tmpdir_env_var=true', 'sandbox_workspace_write.exclude_slash_tmp=true',
    'model_reasoning_effort="medium"', 'web_search="disabled"', 'features.apps=false', 'features.plugins=false', 'features.hooks=false', 'notify=[]',
    'features.default_mode_request_user_input=true',
  ]
  const env = { ...process.env }
  if (windows) {
    overrides.push('windows.sandbox="unelevated"')
    // WindowsApps execution aliases fail with CreateProcessAsUserW error 5 under restricted tokens.
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') || 'Path'
    env[key] = (env[key] || '').split(';').filter(dir => !/\\WindowsApps(?:\\|$)/i.test(dir)).join(';')
  }
  const child = spawn(cli, ['app-server', '--stdio', ...overrides.flatMap(v => ['-c', v])], { cwd, env, windowsHide: true })
  const pending = new Map(), requests = new Map()
  const exited = new Promise(resolve => child.once('close', () => resolve()))
  let seq = 0, closed = false, ready = false
  function close(reason = Error('Codex CLI 已关闭')) {
    if (closed) return exited
    closed = true
    for (const { reject, timer } of pending.values()) { clearTimeout(timer); reject(reason) }
    pending.clear()
    for (const timer of requests.values()) clearTimeout(timer)
    requests.clear()
    child.stdin.end()
    if (child.pid && child.exitCode === null) {
      const kill = setTimeout(() => child.kill('SIGKILL'), 1500).unref()
      exited.then(() => clearTimeout(kill))
    }
    if (ready) onClose()
    return exited
  }
  const abort = () => close()
  signal?.addEventListener('abort', abort, { once: true })
  exited.then(() => signal?.removeEventListener('abort', abort))
  child.on('error', close)
  child.stdin.on('error', close)
  child.stdout.on('error', close)
  child.stderr.resume() // Never forward CLI logs, which can include account details.
  child.on('close', code => close(Error(`Codex app-server 已退出 (${code})，请检查 CLI 版本与配置`)))
  const send = data => child.stdin.write(JSON.stringify(data) + '\n')
  function call(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (closed) return reject(Error('Codex CLI 已关闭'))
      const id = ++seq
      const timer = setTimeout(() => close(Error(`Codex ${method} 超时`)), 60000)
      pending.set(id, { resolve, reject, timer })
      try { send({ id, method, params }) } catch (err) { close(err) }
    })
  }
  function request(id, method, params) {
    if (requests.has(id)) return close(Error('Codex 请求编号重复'))
    function respond(result) {
      if (requests.get(id) !== timer) return false
      clearTimeout(timer)
      requests.delete(id)
      send(result == null ? { id, error: { code: -32601, message: 'Unsupported request' } } : { id, result })
      return true
    }
    function deny() {
      if (method === 'item/tool/requestUserInput') return respond({ answers: {} })
      if (method === 'item/permissions/requestApproval') return respond({ permissions: {}, scope: 'turn' })
      if (method === 'execCommandApproval' || method === 'applyPatchApproval') return respond({ decision: 'timed_out' })
      if (method.endsWith('/requestApproval')) return respond({ decision: 'decline' })
      return respond(null)
    }
    const timer = setTimeout(() => {
      if (deny()) onEvent('approval/timeout', { ...params, method, requestId: id })
    }, 300000)
    requests.set(id, timer)
    if (!ready || !onRequest || !['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/tool/requestUserInput'].includes(method)) return deny()
    Promise.resolve().then(() => requests.get(id) === timer && onRequest(method, params, respond, id)).catch(deny)
  }
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
  lines.on('error', close)
  lines.on('line', line => {
    if (closed || !line.trim()) return
    try {
      const { id, method, params, result, error } = JSON.parse(line)
      if (method && id != null) return request(id, method, params)
      if (method) {
        if (method === 'serverRequest/resolved') {
          clearTimeout(requests.get(params.requestId))
          requests.delete(params.requestId)
        }
        return onEvent(method, params)
      }
      const rpc = pending.get(id)
      if (!rpc) return
      clearTimeout(rpc.timer)
      pending.delete(id)
      if (error) rpc.reject(Object.assign(Error(error.message), { code: error.code }))
      else rpc.resolve(result)
    } catch (err) { close(err) }
  })
  try {
    const hello = await call('initialize', { clientInfo: { name: 'dsh_codex_cli', version: '1.0.0' } })
    send({ method: 'initialized' })
    const version = hello.userAgent?.match(/^[^/]+\/([^ ]+)/)?.[1]
    if (!version) throw Error('无法识别 Codex app-server 版本，请更新 CLI')
    if (quotaOnly) {
      const result = await call('account/rateLimits/read', {})
      await close()
      return result
    }
    const { account, requiresOpenaiAuth } = await call('account/read', { refreshToken: false })
    if (!account && requiresOpenaiAuth !== false) throw Error('Codex CLI 未登录，请先在终端运行 codex login')
    const { config } = await call('config/read', { cwd })
    if (windows) {
      if (config.windows?.sandbox !== 'unelevated') throw Error('无法启用 Windows 受限令牌沙箱，请检查 Codex CLI 配置')
      await checkWindowsSandbox(call, cwd)
    }
    const policy = { cwd, approvalPolicy: 'on-request', approvalsReviewer: 'user', sandbox: 'workspace-write', config: {} }
    for (const name of Object.keys(config.mcp_servers || {})) {
      if (!/^[\w-]+$/.test(name)) throw Error('无法安全禁用外部 MCP 服务')
      policy.config[`mcp_servers.${name}.enabled`] = false
    }
    ready = true
    return { call, close, info: { version, account: account?.type || 'custom', cli }, policy }
  } catch (err) {
    await close()
    throw err
  }
}

module.exports = { connect: options => connect(options), readRateLimits: options => connect(options, true), verify }
