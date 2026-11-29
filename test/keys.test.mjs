// The saved key and the server it belongs to: one key per server, a rerun
// reuses it, uninstall revokes it on the server that made it, and every
// link and check follows that server (dev.sekura.ai here, by
// SEKURA_ENDPOINT). Sekura is a stubbed fetch; nothing reaches the network.
// Run after `npm run build`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-keys-home-'))
const PROJECT = mkdtempSync(join(tmpdir(), 'sekura-keys-project-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
process.env.PATH = mkdtempSync(join(tmpdir(), 'sekura-empty-path-'))
process.env.SEKURA_ENDPOINT = 'https://dev.sekura.ai/mcp'
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_API_KEY

const DEV = 'https://dev.sekura.ai'
const KEY = 'sek_live_DevKeyForTests0123456789WXYZ'
const PROD_KEY = 'sek_live_ProdKeyForTests0123456789ABCD'

// Sekura on dev.sekura.ai, as far as the CLI asks it anything.
const calls = []
let revocation = `${DEV}/oauth/revoke`
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
globalThis.fetch = async (url, init = {}) => {
  const u = new URL(String(url))
  const form = typeof init.body === 'string' && init.headers?.['content-type']?.includes('form') ? Object.fromEntries(new URLSearchParams(init.body)) : null
  const rpc = !form && typeof init.body === 'string' ? JSON.parse(init.body) : null
  calls.push({ url: u.href, method: init.method ?? 'GET', form, tool: rpc?.params?.name, auth: init.headers?.authorization })
  if (u.pathname === '/.well-known/oauth-authorization-server') return json(200, { issuer: u.origin, ...(revocation ? { revocation_endpoint: revocation } : {}) })
  if (u.pathname === '/oauth/revoke') return new Response('', { status: 200 })
  if (u.pathname === '/mcp' && !rpc) return json(401, { error: 'invalid_token' })
  if (u.pathname === '/mcp' && rpc.method === 'ping') return json(200, { jsonrpc: '2.0', id: rpc.id, result: {} })
  if (u.pathname.startsWith('/api/cli/v1/')) return json(404, { ok: false })
  if (u.pathname === '/mcp') {
    const data = { email: 'dev@example.test', termsAccepted: true, emailVerified: true, links: { dashboard: `${DEV}/app`, start: `${DEV}/app/start` } }
    if (rpc.params.name === 'listRepositories') return json(200, { result: { structuredContent: { installations: [{ account: 'acme', repositories: [{ fullName: 'acme/api' }] }] } } })
    return json(200, { result: { structuredContent: data } })
  }
  throw new Error(`unexpected ${u.href}`)
}

let said = ''
const write = process.stderr.write.bind(process.stderr)
process.stderr.write = (s, ...rest) => { said += String(s); return write(s, ...rest) }

const { ENDPOINT, DOCS, SETTINGS, ENDPOINT_SOURCE } = await import('../dist/catalogue.js')
const { credentialsPath, saveKey, readKey, readSavedKey, savedKeys, forgetKey, revokeKey, keyName, savedCredentials, readToolKey, saveToolKey } = await import('../dist/auth.js')
const { currentSession, toolKeyFor } = await import('../dist/session.js')
const { runInit } = await import('../dist/commands/init.js')
const { runStatus } = await import('../dist/commands/status.js')
const { runUninstall } = await import('../dist/commands/uninstall.js')

const stored = () => JSON.parse(readFileSync(credentialsPath(), 'utf8'))
mkdirSync(join(HOME, '.cursor'), { recursive: true })

test('every link follows the server in SEKURA_ENDPOINT', () => {
  assert.equal(ENDPOINT, 'https://dev.sekura.ai/mcp')
  assert.equal(ENDPOINT_SOURCE, 'env')
  assert.equal(DOCS, `${DEV}/connect/`)
  assert.equal(SETTINGS, `${DEV}/app/settings`)
})

test('a key saved for dev sits beside production\'s, and neither replaces the other', () => {
  mkdirSync(join(HOME, '.config', 'sekura'), { recursive: true })
  writeFileSync(credentialsPath(), JSON.stringify({ current: 'https://sekura.ai/mcp', keys: { 'https://sekura.ai/mcp': { key: PROD_KEY, createdAt: '2026-11-26T10:00:00Z' } } }))
  assert.equal(readSavedKey(), null, 'production\'s key is not used against dev')
  saveKey(KEY, 'dev@example.test')
  const s = stored()
  assert.equal(s.current, ENDPOINT)
  assert.equal(s.keys['https://sekura.ai/mcp'].key, PROD_KEY)
  assert.equal(s.keys[ENDPOINT].key, KEY)
  assert.equal(readKey(), KEY)
  assert.equal(forgetKey(), true)
  assert.equal(stored().keys['https://sekura.ai/mcp'].key, PROD_KEY, 'forgetting dev\'s key keeps production\'s')
  assert.equal(stored().current, 'https://sekura.ai/mcp')
  rmSync(credentialsPath())
})

test('a key in the 0.4.1 shape is used here, and filed under this server once Sekura takes it', async () => {
  mkdirSync(join(HOME, '.config', 'sekura'), { recursive: true })
  writeFileSync(credentialsPath(), JSON.stringify({ key: KEY, createdAt: '2026-11-27T10:00:00Z' }))
  assert.equal(readKey(), KEY)
  const s = await currentSession()
  assert.equal(s.key, KEY)
  assert.equal(s.kind, 'legacy', 'a key saved before 0.5.0 is the one the tools share')
  assert.deepEqual(await toolKeyFor(s), { key: KEY, separate: false, minted: false })
  assert.deepEqual(Object.keys(stored().keys), [ENDPOINT])
  assert.equal(stored().current, ENDPOINT)
})

test('init reuses the saved key: no new sign-in, no new key, and the links name dev', async () => {
  calls.length = 0
  said = ''
  const r = await runInit({ yes: true, scope: 'user', tools: 'cursor', skill: false, cwd: PROJECT, verify: false })
  assert.equal(r.failed, 0)
  assert.ok(!calls.some((c) => c.url.includes('/oauth/')), 'nothing was registered or minted')
  assert.equal(stored().keys[ENDPOINT].key, KEY)
  assert.equal(JSON.parse(readFileSync(join(HOME, '.cursor', 'mcp.json'), 'utf8')).mcpServers.sekura.headers.Authorization, `Bearer ${KEY}`)
  assert.match(said, /Sekura server: https:\/\/dev\.sekura\.ai\/mcp \(from (--endpoint or )?SEKURA_ENDPOINT\)/)
  assert.match(said, /Documentation and every other tool: https:\/\/dev\.sekura\.ai\/connect\//)
  assert.doesNotMatch(said, /https:\/\/sekura\.ai/, 'production is named nowhere')
  assert.ok(!said.includes(KEY))
})

test('status checks the dev server, not production', async () => {
  calls.length = 0
  said = ''
  await runStatus({ cwd: PROJECT })
  assert.ok(calls.some((c) => c.url === 'https://dev.sekura.ai/mcp' && c.method === 'POST' && !c.tool && c.auth === `Bearer ${KEY}`), 'the endpoint check, with the key')
  assert.ok(calls.every((c) => c.url.startsWith(DEV)), calls.map((c) => c.url).join(', '))
  assert.match(said, /https:\/\/dev\.sekura\.ai\/mcp answers and takes your key/)
  assert.doesNotMatch(said, /https:\/\/sekura\.ai/)
})

test('uninstall lists the key it will revoke, revokes it on dev, then deletes it', async () => {
  calls.length = 0
  said = ''
  const failed = await runUninstall({ yes: true, scope: 'user', cwd: PROJECT, keepSkill: true })
  assert.equal(failed, 0)
  assert.match(said, /the key saved for dev\.sekura\.ai: revoked on Sekura, then deleted from /)
  const posted = calls.filter((c) => c.method === 'POST' && c.url === `${DEV}/oauth/revoke`)
  assert.equal(posted.length, 1)
  assert.equal(posted[0].form.token, KEY)
  assert.equal(posted[0].form.token_type_hint, 'access_token')
  assert.match(said, /Revoked the saved key on dev\.sekura\.ai/)
  assert.ok(!existsSync(credentialsPath()))
  assert.match(said, /To end the connection on Sekura's side too: https:\/\/dev\.sekura\.ai\/app\/settings → Agents and API keys\./)
  assert.doesNotMatch(said, /https:\/\/sekura\.ai/)
  assert.ok(!said.includes(KEY), 'the key is never printed')
})

test('a server with no revocation endpoint is named, with the key to revoke and where', async () => {
  saveKey(KEY)
  revocation = null
  said = ''
  await runUninstall({ yes: true, scope: 'user', cwd: PROJECT, keepSkill: true })
  revocation = `${DEV}/oauth/revoke`
  assert.ok(said.includes(`dev.sekura.ai did not revoke the saved key from here. Revoke "${keyName()}" at ${DEV}/app/settings → Agents and API keys.`), said)
  assert.ok(!existsSync(credentialsPath()))
  assert.ok(!said.includes(KEY))
})

test('the key goes only to a revocation endpoint on its own server', async () => {
  calls.length = 0
  revocation = 'https://evil.example/oauth/revoke'
  assert.equal(await revokeKey(KEY, ENDPOINT), 'unsupported')
  revocation = `${DEV}/oauth/revoke`
  assert.ok(!calls.some((c) => c.url.startsWith('https://evil.example')))
})

test('SEKURA_API_KEY is never revoked, and --keep-login revokes nothing', async () => {
  saveKey(KEY)
  process.env.SEKURA_API_KEY = PROD_KEY
  calls.length = 0
  said = ''
  await runUninstall({ yes: true, scope: 'user', cwd: PROJECT, keepSkill: true })
  const revoked = calls.filter((c) => c.url.includes('/oauth/revoke')).map((c) => c.form.token)
  assert.deepEqual(revoked, [KEY], 'only the key the CLI saved')
  assert.match(said, /SEKURA_API_KEY is set\. That key is yours, so it was not revoked\./)
  delete process.env.SEKURA_API_KEY
  saveKey(KEY)
  calls.length = 0
  await runUninstall({ yes: true, scope: 'user', cwd: PROJECT, keepSkill: true, keepLogin: true })
  assert.ok(!calls.some((c) => c.url.includes('/oauth/revoke')))
  assert.equal(savedKeys().length, 1)
})

test('the key the coding tools were given stays recorded through a sign-out and a new sign-in, and uninstall revokes it', async () => {
  const TOOL_KEY = 'sek_live_ToolKeyForTests0123456789TOOL'
  const NEXT_KEY = 'sek_live_NextKeyForTests0123456789NEXT'
  rmSync(credentialsPath(), { force: true })
  mkdirSync(join(HOME, '.config', 'sekura'), { recursive: true })
  writeFileSync(credentialsPath(), JSON.stringify({ current: ENDPOINT, keys: { [ENDPOINT]: { key: KEY, createdAt: '2026-11-27T10:00:00Z' } } }))
  assert.equal(savedCredentials().key, KEY, 'a 0.4.2 file reads as before')
  assert.equal(savedCredentials().kind, undefined)
  assert.equal(readToolKey(), null)
  saveKey(KEY, 'dev@example.test', 'cli')
  assert.equal(saveToolKey(TOOL_KEY), true)
  assert.equal(stored().keys[ENDPOINT].toolKey, TOOL_KEY)
  assert.equal(stored().keys[ENDPOINT].kind, 'cli')
  assert.equal(forgetKey(), true)
  assert.equal(readKey(), null, 'signed out')
  assert.equal(readToolKey(), TOOL_KEY, 'the tools\' key is still recorded')
  assert.deepEqual(savedKeys().map((k) => [k.endpoint, k.key]), [[ENDPOINT, TOOL_KEY]])
  saveKey(NEXT_KEY, 'dev@example.test', 'cli')
  assert.equal(stored().keys[ENDPOINT].toolKey, TOOL_KEY, 'a new sign-in takes the recorded key back')
  assert.equal(stored().tools, undefined)
  assert.equal(forgetKey(), true)
  calls.length = 0
  said = ''
  await runUninstall({ yes: true, scope: 'user', cwd: PROJECT, keepSkill: true })
  assert.deepEqual(calls.filter((c) => c.url === `${DEV}/oauth/revoke`).map((c) => c.form.token), [TOOL_KEY])
  assert.ok(!existsSync(credentialsPath()))
  assert.ok(!said.includes(TOOL_KEY))
})

/** ENDPOINT as a fresh CLI would read it, with this credentials file and no SEKURA_ENDPOINT. */
function endpointWith(file) {
  const h = mkdtempSync(join(tmpdir(), 'sekura-keys-fresh-'))
  if (file) { mkdirSync(join(h, '.config', 'sekura'), { recursive: true }); writeFileSync(join(h, '.config', 'sekura', 'credentials.json'), JSON.stringify(file)) }
  const env = { ...process.env, SEKURA_HOME: h, HOME: h }
  delete env.SEKURA_ENDPOINT
  delete env.XDG_CONFIG_HOME
  const catalogue = fileURLToPath(new URL('../dist/catalogue.js', import.meta.url))
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(pathToFileURL(catalogue).href)}); console.log(JSON.stringify([m.ENDPOINT, m.DOCS, m.ENDPOINT_SOURCE]))`], { env, encoding: 'utf8' })
  rmSync(h, { recursive: true, force: true })
  assert.equal(r.status, 0, r.stderr)
  return JSON.parse(r.stdout)
}

test('without SEKURA_ENDPOINT, the CLI follows the server the saved key is from', () => {
  assert.deepEqual(endpointWith({ current: 'https://dev.sekura.ai/mcp', keys: { 'https://dev.sekura.ai/mcp': { key: KEY, createdAt: 'x' } } }), ['https://dev.sekura.ai/mcp', `${DEV}/connect/`, 'saved'])
  assert.deepEqual(endpointWith(null), ['https://sekura.ai/mcp', 'https://sekura.ai/connect/', 'default'])
  assert.deepEqual(endpointWith({ key: KEY, createdAt: 'x' }), ['https://sekura.ai/mcp', 'https://sekura.ai/connect/', 'default'], 'the 0.4.1 shape names no server')
  assert.equal(endpointWith({ current: 'http://evil.example/mcp', keys: {} })[0], 'https://sekura.ai/mcp', 'a plain-http address is not followed')
})

test.after(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(PROJECT, { recursive: true, force: true }) })
