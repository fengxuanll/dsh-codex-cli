'use strict'

// Run against stock DSH with the package installed and Codex signed in.
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { mkdtempSync, readFileSync, mkdirSync, copyFileSync, writeFileSync } = require('node:fs')
const path = require('node:path')
const { tmpdir } = require('node:os')

const root = path.resolve(process.argv[2])
const home = mkdtempSync(path.join(process.argv[3] ? path.resolve(process.argv[3]) : tmpdir(), 'DSH Codex Web '))
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: home, DSH_INSTALL_DIR: root,
  DSH_PROFILE: 'web', DSH_PROFILE_DIR: path.join(home, 'profiles/web') }
delete env.DSH_SESSION_ID
delete env.DSH_WEB_URL

const probe = path.join(home, 'node_modules/codex-session-probe')
mkdirSync(probe, { recursive: true })
copyFileSync(path.join(__dirname, 'session-probe.cjs'), path.join(probe, 'index.js'))
const patch = path.join(home, 'probe.yml')
writeFileSync(patch, '- insert:\n    - id: codex-session-probe\n      name: codex-session-probe\n      config: {}\n')

async function check(phase) {
  const enabled = phase !== 'absent'
  const args = [path.join(root, 'lib/bin.js'), 'web']
  if (enabled) args.push('--patch', path.resolve(__dirname, '../cordis.patch.yml'), '--patch', patch)
  args.push('--no-open', '--host', '127.0.0.1', '--port', '0')
  const child = spawn(env.DSH_NODE_EXECUTABLE || process.execPath, args, { env, windowsHide: true })
  const done = new Promise(resolve => child.once('close', resolve))
  const timer = setTimeout(() => child.kill(), 45000)
  // Never emit the launch URL or cookie, even on failure.
  let output = ''
  child.stderr.on('data', data => { output += data })
  try {
    for await (const data of child.stdout) {
      output += data
      const url = output.match(/http:\/\/127\.0\.0\.1:\d+\/\?token=\S+(?=\s)/)?.[0]
      if (!url) continue
      if (enabled) assert(output.includes(`PROBE ${phase}`), `Session not ${phase}`)
      if (enabled) console.log('Native catalog:', output.match(/PROBE models (\d+)/)?.[1], 'switched:', output.includes('PROBE switched'))
      assert(!/did not activate|missing compatible/.test(output), 'DSH startup warning')
      const login = await fetch(url, { redirect: 'manual' })
      assert.equal(login.status, 303)
      const cookie = login.headers.getSetCookie().map(v => v.split(';')[0]).join('; ')
      const get = async route => {
        const target = new URL(route, url)
        assert.equal(target.origin, new URL(url).origin)
        const res = await fetch(target, { headers: { cookie }, redirect: 'error' })
        assert.equal(res.status, 200)
        return res.text()
      }
      const html = await get('/')
      assert(html.includes('__DSH_BOOT__'))
      const entry = html.match(/"id":"@local\/dsh-codex-cli","url":"([^"]+)"/)
      assert.equal(Boolean(entry), enabled)
      if (entry) {
        const script = await get(entry[1])
        assert(script.replaceAll('\r\n', '\n').includes(readFileSync(path.resolve(__dirname, '../client.js'), 'utf8').replaceAll('\r\n', '\n').trim()), 'Wrong client bundle')
      }
      console.log('PASS Web boot: Codex CLI', phase)
      return
    }
    throw Error('No DSH Web launch URL')
  } finally {
    clearTimeout(timer)
    child.kill()
    await done
  }
}

async function main() {
  for (const phase of ['created', 'absent', 'restored']) await check(phase)
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
