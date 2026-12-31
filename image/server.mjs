import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import {spawn, execFile} from 'node:child_process'
import {validate, caddyfile, mergeApps} from './lib.mjs'

const DATA = process.env.DATA_DIR ?? '/data'
const RUN = process.env.RUN_DIR ?? '/tmp'
const LAN_IP = process.env.LAN_IP
const UPSTREAM = process.env.UPSTREAM ?? '10.21.0.1'
const PORT = Number(process.env.SETTINGS_PORT ?? 8080)
const INTERNAL_TLS = process.env.INTERNAL_TLS === '1' // tests only
const CONFIG = `${DATA}/config.json`
const CADDYFILE = `${RUN}/Caddyfile`
const DETECTED = `${DATA}/detected/apps.json`
const TS_SOCKET = `${RUN}/tailscaled.sock`
if (!LAN_IP) throw new Error('LAN_IP is not set')

// The settings page must only be reachable through Umbrel's login, so it
// listens on the internal Umbrel network and never on the LAN address.
function settingsAddress() {
  if (process.env.SETTINGS_BIND) return process.env.SETTINGS_BIND
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list) if (i.family === 'IPv4' && i.address.startsWith('10.21.')) return i.address
  throw new Error('Umbrel network address not found')
}

let config = {domain: '', token: '', apps: [], overrides: {}}
let detected = []
const activeApps = () => mergeApps(detected, config.overrides, config.apps)
try { config = {...config, ...JSON.parse(fs.readFileSync(CONFIG, 'utf8'))} } catch (e) { if (e.code !== 'ENOENT') throw e }
const state = {dns: 'not set up', caddy: 'stopped', caddyLog: []}

function save() {
  fs.writeFileSync(`${CONFIG}.tmp`, JSON.stringify(config, null, 2), {mode: 0o600})
  fs.renameSync(`${CONFIG}.tmp`, CONFIG)
}
const redact = (s) => (config.token ? s.replaceAll(config.token, '[token]') : s)

async function updateDns() {
  if (!config.domain || !config.token || INTERNAL_TLS) return
  try {
    const q = new URLSearchParams({domains: config.domain, token: config.token, ip: LAN_IP})
    const r = await fetch(`https://www.duckdns.org/update?${q}`, {signal: AbortSignal.timeout(15000)})
    state.dns = (await r.text()).trim().startsWith('OK')
      ? `ok, points to ${LAN_IP}`
      : 'refused by DuckDNS: check that the name is in your account and the token is right'
  } catch { state.dns = 'DuckDNS could not be reached, will retry' }
}

let caddy
let restartTimer
function startCaddy() {
  clearTimeout(restartTimer)
  if (!config.domain || (!config.token && !INTERNAL_TLS)) return
  // Docker can start the container without its LAN address when the network
  // port is busy. Say so instead of letting Caddy fail with a bind error.
  const hasIp = LAN_IP.startsWith('127.') || Object.values(os.networkInterfaces()).flat().some((i) => i.address === LAN_IP)
  if (!hasIp) {
    state.caddy = `stopped: this app did not get the address ${LAN_IP}, check the network port ("parent") in docker-compose.yml`
    console.error(state.caddy)
    return
  }
  fs.writeFileSync(CADDYFILE, caddyfile({domain: config.domain, apps: activeApps()}, {
    lanIp: LAN_IP, upstream: UPSTREAM, dataDir: DATA, internalTls: INTERNAL_TLS, adminSocket: `${RUN}/caddy.sock`,
  }))
  const child = spawn('caddy', ['run', '--config', CADDYFILE, '--adapter', 'caddyfile'], {
    env: {PATH: process.env.PATH, HOME: DATA, XDG_CONFIG_HOME: RUN, DUCKDNS_TOKEN: config.token},
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  caddy = child
  state.caddy = 'running'
  child.stderr.on('data', (d) => {
    const text = redact(String(d))
    process.stderr.write(text)
    for (const line of text.split('\n')) {
      if (!/"level":"(error|warn)"|^Error/.test(line)) continue
      state.caddyLog = [...state.caddyLog, line.slice(0, 400)].slice(-5)
    }
  })
  child.on('error', (e) => { state.caddy = `failed: ${e.message}` })
  child.on('exit', (code) => {
    if (caddy !== child) return
    state.caddy = `stopped (code ${code}), restarting`
    restartTimer = setTimeout(startCaddy, 10000)
  })
}
async function restartCaddy() {
  const old = caddy
  caddy = undefined
  if (old && old.exitCode === null && old.signalCode === null) {
    const gone = new Promise((r) => old.once('exit', r))
    old.kill('SIGTERM')
    const force = setTimeout(() => old.kill('SIGKILL'), 8000)
    await gone
    clearTimeout(force)
  }
  state.caddyLog = []
  startCaddy()
}

const ts = (...args) => new Promise((resolve) =>
  execFile('tailscale', [`--socket=${TS_SOCKET}`, ...args], {timeout: 15000}, (error, stdout) => resolve({error, stdout})))

function startTailscaled() {
  if (process.env.DISABLE_TAILSCALE === '1') return
  const child = spawn('tailscaled', ['--tun=userspace-networking', `--socket=${TS_SOCKET}`, `--statedir=${DATA}/tailscale`, '--port=0'],
    {stdio: ['ignore', 'ignore', 'ignore']})
  child.on('error', () => {})
  child.on('exit', () => setTimeout(startTailscaled, 10000))
}
const tsUp = () => ts('up', '--hostname=umbrel-subdomains', `--advertise-routes=${LAN_IP}/32`, '--accept-dns=false', '--timeout=5s')
async function tsStatus() {
  const {stdout} = await ts('status', '--json')
  try {
    const s = JSON.parse(stdout)
    const url = /^https:\/\/login\.tailscale\.com\//.test(s.AuthURL ?? '') ? s.AuthURL : ''
    const routes = s.Self?.AllowedIPs ?? []
    return {state: s.BackendState, url, routeApproved: routes.includes(`${LAN_IP}/32`)}
  } catch { return {state: 'not running', url: '', routeApproved: false} }
}

function body(req) {
  return new Promise((resolve, reject) => {
    let s = ''
    req.on('data', (d) => { s += d; if (s.length > 100000) { reject(new Error('too large')); req.destroy() } })
    req.on('end', () => { try { resolve(JSON.parse(s || '{}')) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}

let queue = Promise.resolve()
function readDetected() {
  let next
  try { next = JSON.parse(fs.readFileSync(DETECTED, 'utf8')) } catch { return false }
  if (!Array.isArray(next)) return false
  next = next.filter((a) => /^[a-z0-9-]{1,63}$/.test(a?.id) && /^[a-z0-9-]{1,63}$/.test(a?.name) && Number.isInteger(a?.port) && a.port > 0 && a.port < 65536)
  const before = JSON.stringify(activeApps())
  detected = next
  return JSON.stringify(activeApps()) !== before
}
const page = fs.readFileSync(new URL('./index.html', import.meta.url))
const server = http.createServer(async (req, res) => {
  const json = (code, v) => { res.writeHead(code, {'content-type': 'application/json', 'cache-control': 'no-store'}); res.end(JSON.stringify(v)) }
  try {
    if (req.method === 'GET' && req.url === '/') {
      res.writeHead(200, {'content-type': 'text/html; charset=utf-8', 'x-frame-options': 'DENY',
        'content-security-policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; frame-ancestors 'none'"})
      return res.end(page)
    }
    if (req.method === 'GET' && req.url === '/api/state')
      return json(200, {domain: config.domain, hasToken: Boolean(config.token), apps: activeApps(), manual: config.apps, detected, overrides: config.overrides, lanIp: LAN_IP, ...state, tailscale: await tsStatus()})
    if (req.method === 'POST') {
      // A JSON content type forces a CORS preflight, which blocks cross-site posts.
      if (!String(req.headers['content-type']).startsWith('application/json')) return json(415, {errors: ['JSON only']})
      const input = await body(req)
      if (req.url === '/api/config') {
        const {errors, value} = validate(input)
        if (!value.token && !config.token && !INTERNAL_TLS) errors.push('DuckDNS token is missing.')
        if (errors.length) return json(400, {errors})
        queue = queue.catch(() => {}).then(async () => {
          config = {...value, token: value.token || config.token}
          save()
          await updateDns()
          await restartCaddy()
        })
        await queue
        return json(200, {ok: true})
      }
      if (req.url === '/api/tailscale') { await tsUp(); return json(200, await tsStatus()) }
    }
    json(404, {errors: ['not found']})
  } catch { if (!res.headersSent) json(400, {errors: ['Request failed']}) }
})

fs.mkdirSync(`${DATA}/tailscale`, {recursive: true, mode: 0o700})
server.listen(PORT, settingsAddress(), () => console.log(`settings on ${server.address().address}:${PORT}, proxy on ${LAN_IP}`))
startTailscaled()
readDetected()
updateDns().then(startCaddy)
setInterval(() => { if (readDetected()) queue = queue.catch(() => {}).then(restartCaddy) }, Number(process.env.DETECT_MS ?? 15000))
setInterval(updateDns, 6 * 3600 * 1000)
for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { const c = caddy; caddy = undefined; c?.kill('SIGTERM'); setTimeout(() => process.exit(0), 1500) })
