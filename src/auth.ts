// Signing in to Sekura from the terminal, once, so the tools do not have to.
//
// OAuth 2.1 against sekura.ai, the way the tools themselves do it: a client
// registered on the spot (public, no secret), PKCE S256, and a loopback
// redirect on a port picked per run (RFC 8252; sekura.ai accepts any port
// on 127.0.0.1 for a client that registered a loopback URI). What comes back
// is an ordinary `sek_live_` key with no expiry, listed and revocable under
// Settings → Agents and API keys, bound to the MCP address (RFC 8707).
// Where the browser is on another machine (SSH, a container, --device, or
// none to open here), the same client signs in with a code instead
// (device.ts, RFC 8628).
//
// The key is kept in ~/.config/sekura/credentials.json, readable by the
// person only, one per server, so a rerun of `init` or `login` reuses it
// instead of minting another. SEKURA_API_KEY in the environment wins over
// the file, and is never revoked here: it is a key the person made.

import { createHash, randomBytes } from 'node:crypto'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs'
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import { ENDPOINT, HOST, PRODUCTION, credentialsPath, usableEndpoint } from './catalogue.js'
import { reach, refusal, withAgent } from './errors.js'
import { hasBrowser, openBrowser } from './open.js'
import { DEVICE_GRANT, deviceSignIn, remoteSession, type DeviceShown, type Poll } from './device.js'

export const ISSUER = new URL(ENDPOINT).origin

// ── the stored keys ────────────────────────────────────────────────────────
//
// One key per server, under the address it was made for, and `current`
// naming the last one saved (catalogue.ts reads it for ENDPOINT). Until
// 0.4.2 the file held a single key with no address, so a sign-in on
// dev.sekura.ai overwrote production's key, and a run against the other
// server found a key it did not know, forgot it, and signed in again: each
// switch left one more live key on Sekura that nobody held (27 November
// 2026, fourteen in a day). The old shape is still read, as the key for
// whichever server this run talks to, which is how 0.4.1 used it.

export type KeyKind = 'cli' | 'legacy'

export type Credentials = { key: string; email?: string; createdAt: string; kind?: KeyKind; toolKey?: string }

type Store = { current?: string; keys: Record<string, Credentials>; legacy?: Credentials; tools?: Record<string, string> }

export { credentialsPath }

const valid = (c: unknown): c is Credentials => !!c && typeof (c as Credentials).key === 'string' && !!(c as Credentials).key

function readStore(): Store {
  try {
    const c = JSON.parse(readFileSync(credentialsPath(), 'utf8')) as Record<string, unknown>
    if (valid(c)) return { keys: {}, legacy: c }
    const keys: Record<string, Credentials> = {}
    for (const [at, v] of Object.entries((c?.keys ?? {}) as Record<string, unknown>)) if (usableEndpoint(at) && valid(v)) keys[at] = v
    const tools: Record<string, string> = {}
    for (const [at, v] of Object.entries((c?.tools ?? {}) as Record<string, unknown>)) if (usableEndpoint(at) && typeof v === 'string' && v && !keys[at]) tools[at] = v
    return { current: typeof c?.current === 'string' ? c.current : undefined, keys, ...(Object.keys(tools).length ? { tools } : {}) }
  } catch { return { keys: {} } }
}

function writeStore(s: Store): void {
  const p = credentialsPath()
  const tools = Object.fromEntries(Object.entries(s.tools ?? {}).filter(([at, t]) => t && !s.keys[at]))
  const orphans = Object.keys(tools).length > 0
  if (!Object.keys(s.keys).length && !orphans) { if (existsSync(p)) rmSync(p); return }
  if (!s.current || !s.keys[s.current]) s.current = Object.keys(s.keys)[0]
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
  try { chmodSync(dirname(p), 0o700) } catch {}
  writeFileSync(p, JSON.stringify({ current: s.current, keys: s.keys, ...(orphans ? { tools } : {}) }, null, 2) + '\n', { mode: 0o600 })
  try { chmodSync(p, 0o600) } catch { /* Windows */ }
}

/** The key saved for this server, never SEKURA_API_KEY. */
export function readSavedKey(endpoint = ENDPOINT): string | null {
  const s = readStore()
  return s.keys[endpoint]?.key ?? s.legacy?.key ?? null
}

export function readKey(): string | null {
  const env = process.env.SEKURA_API_KEY?.trim()
  if (env) return env
  return readSavedKey()
}

/** Every key saved here, with the server it belongs to. */
export function savedKeys(): (Credentials & { endpoint: string })[] {
  const s = readStore()
  const out = Object.entries(s.keys).map(([endpoint, c]) => ({ ...c, endpoint }))
  if (s.legacy) out.push({ ...s.legacy, endpoint: ENDPOINT })
  for (const [endpoint, key] of Object.entries(s.tools ?? {})) if (!s.keys[endpoint]) out.push({ key, createdAt: '', kind: 'legacy', endpoint })
  return out
}

export function saveKey(key: string, email?: string, kind?: KeyKind): string {
  const s = readStore()
  // A key in the old shape is filed under this server first, as 0.4.1 used it.
  if (s.legacy && s.legacy.key !== key && !s.keys[ENDPOINT]) s.keys[ENDPOINT] = s.legacy
  const toolKey = s.keys[ENDPOINT]?.toolKey ?? s.tools?.[ENDPOINT]
  s.keys[ENDPOINT] = { key, ...(email ? { email } : {}), createdAt: new Date().toISOString(), ...(kind ? { kind } : {}), ...(toolKey && toolKey !== key ? { toolKey } : {}) }
  if (s.tools) delete s.tools[ENDPOINT]
  s.current = ENDPOINT
  delete s.legacy
  writeStore(s)
  return credentialsPath()
}

export function savedCredentials(endpoint = ENDPOINT): Credentials | null {
  const s = readStore()
  return s.keys[endpoint] ?? s.legacy ?? null
}

export function readToolKey(endpoint = ENDPOINT): string | null {
  const s = readStore()
  const t = s.keys[endpoint]?.toolKey ?? s.tools?.[endpoint]
  return typeof t === 'string' && t ? t : null
}

export function saveToolKey(toolKey: string | null, endpoint = ENDPOINT): boolean {
  const s = readStore()
  const c = s.keys[endpoint]
  if (!c) {
    if (toolKey || !s.tools?.[endpoint]) return false
    delete s.tools[endpoint]
    writeStore(s)
    return true
  }
  if (toolKey) c.toolKey = toolKey
  else delete c.toolKey
  writeStore(s)
  return true
}

/** Files a key read in the old shape under this server, once Sekura has
 *  said it is this server's. */
export function adoptSavedKey(): void {
  const s = readStore()
  if (!s.legacy) return
  s.keys[ENDPOINT] = s.legacy
  s.current = ENDPOINT
  delete s.legacy
  writeStore(s)
}

/** Forgets this server's key; another server's stays. A key in the old
 *  shape that this (non-production) server does not know was most likely
 *  made on production, which is where 0.4.1 signed in unless told
 *  otherwise: it is kept as production's rather than thrown away live. */
export function forgetKey(endpoint = ENDPOINT): boolean {
  const s = readStore()
  if (s.legacy) {
    if (endpoint !== PRODUCTION && !s.keys[PRODUCTION]) s.keys[PRODUCTION] = s.legacy
    delete s.legacy
    writeStore(s)
    return true
  }
  if (!s.keys[endpoint]) return false
  const kept = s.keys[endpoint].toolKey
  if (kept && kept !== s.keys[endpoint].key) s.tools = { ...(s.tools ?? {}), [endpoint]: kept }
  delete s.keys[endpoint]
  if (s.current === endpoint) delete s.current
  writeStore(s)
  return true
}

/** Forgets every saved key. */
export function forgetAllKeys(): boolean {
  const p = credentialsPath()
  if (!existsSync(p)) return false
  rmSync(p)
  return true
}

/** The host a key belongs to, as a person reads it: dev.sekura.ai. */
export const hostOf = (endpoint: string): string => { try { return new URL(endpoint).host } catch { return endpoint } }

// ── revoking a key ─────────────────────────────────────────────────────────

export type Revoke = 'revoked' | 'unsupported' | 'failed'

/**
 * Asks the server that made the key to revoke it (OAuth token revocation,
 * RFC 7009), with the key as its own proof. The endpoint is the one the
 * server advertises (RFC 8414 `revocation_endpoint`), and only on that same
 * origin: a metadata document that named another host would otherwise be
 * handed the key. 'unsupported' when the server advertises none.
 */
export async function revokeKey(key: string, endpoint = ENDPOINT): Promise<Revoke> {
  const origin = new URL(endpoint).origin
  try {
    const m = await fetch(`${origin}/.well-known/oauth-authorization-server`, withAgent({ headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) }))
    const doc = m.ok ? ((await m.json().catch(() => null)) as { revocation_endpoint?: unknown } | null) : null
    if (typeof doc?.revocation_endpoint !== 'string') return 'unsupported'
    let at: URL
    try { at = new URL(doc.revocation_endpoint) } catch { return 'unsupported' }
    if (at.origin !== origin) return 'unsupported'
    const r = await fetch(at.href, withAgent({
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({ token: key, token_type_hint: 'access_token' }).toString(),
      signal: AbortSignal.timeout(10_000),
    }))
    return r.ok ? 'revoked' : 'failed'
  } catch { return 'failed' }
}

/** The name Sekura gives the CLI's key, for finding it in Settings. */
export const keyName = (): string => `Sekura CLI (${hostname().slice(0, 60)})`

/** A key as it may be shown: the prefix and the last four characters. */
export function redact(key: string): string {
  const m = /^(sek_[a-z]+_)/.exec(key)
  return `${m ? m[1] : ''}…${key.slice(-4)}`
}

/** Every key in a piece of text, redacted. */
export const redactAll = (s: string): string => s.replace(/sek_[a-z]+_[A-Za-z0-9]+/g, (k) => redact(k))

// ── PKCE ───────────────────────────────────────────────────────────────────

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

export function pkce(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32))
  return { verifier, challenge: b64url(createHash('sha256').update(verifier).digest()) }
}

// ── the browser ────────────────────────────────────────────────────────────

export { hasBrowser, openBrowser }

// ── the loopback callback ──────────────────────────────────────────────────

const PAGE = (title: string, body: string) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;max-width:32em;margin:4em auto;padding:0 1em"><h1 style="font-size:1.4em">${title}</h1><p>${body}</p>`

export type Callback = { code: string } | { error: string }

/** What one request to the callback means, given the state this run sent. */
export function readCallback(url: URL, state: string): Callback | null {
  if (url.pathname !== '/callback') return null
  if (url.searchParams.get('state') !== state) return { error: 'the sign-in came back with another state; start again' }
  const iss = url.searchParams.get('iss')
  if (iss !== null && iss !== ISSUER) return { error: `the sign-in came back from ${iss}, not ${ISSUER}` }
  const err = url.searchParams.get('error')
  if (err) return { error: url.searchParams.get('error_description') || err }
  const code = url.searchParams.get('code')
  return code ? { code } : { error: 'the sign-in came back without a code' }
}

/** Listens on 127.0.0.1, on a port the system picks, for one callback. */
export async function listen(state: string, timeoutMs: number): Promise<{ redirectUri: string; result: Promise<Callback>; close: () => void }> {
  let settle!: (c: Callback) => void
  const result = new Promise<Callback>((r) => { settle = r })
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const r = readCallback(new URL(req.url ?? '/', 'http://127.0.0.1'), state)
    if (!r) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end('code' in r
      ? PAGE('Signed in to Sekura', 'You can close this tab and go back to the terminal.')
      : PAGE('Sekura could not sign you in', r.error.replace(/</g, '&lt;')))
    settle(r)
  })
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', () => ok()) })
  const port = (server.address() as { port: number }).port
  const timer = setTimeout(() => settle({ error: 'no answer from the browser in time' }), timeoutMs)
  timer.unref()
  let closed = false
  const close = () => { if (closed) return; closed = true; clearTimeout(timer); server.close(); server.closeAllConnections?.() }
  return { redirectUri: `http://127.0.0.1:${port}/callback`, result, close }
}

// ── the flow ───────────────────────────────────────────────────────────────

async function post(path: string, body: string, type: string): Promise<Record<string, unknown>> {
  const r = await reach(`${ISSUER}${path}`, { method: 'POST', headers: { 'content-type': type, accept: 'application/json' }, body })
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) throw new Error(refusal(data, r.status))
  return data
}

/** One public client for both ways in: the loopback redirect and the
 *  device code. sekura.ai accepts any port on the registered loopback URI. */
export async function register(): Promise<string> {
  const reg = await post('/oauth/register', JSON.stringify({
    client_name: keyName(),
    redirect_uris: ['http://127.0.0.1/callback'],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', DEVICE_GRANT],
    response_types: ['code'],
  }), 'application/json')
  const clientId = String(reg.client_id ?? '')
  if (!clientId) throw new Error(`${HOST} did not register the CLI`)
  return clientId
}

export type SignInOptions = Poll & {
  open?: boolean
  timeoutMs?: number
  /** Told the address before the browser is asked to open it, so it can be
   *  printed for a browser that does not open. */
  onUrl?: (url: string) => void
  /** true: the device code, whatever the machine. Unset: the device code
   *  when this terminal is remote or has no browser to open. */
  device?: boolean
  onCode?: (c: DeviceShown) => void
  /** Told why the device code is used instead of the browser. */
  onDevice?: (why: string) => void
}

/** Signs in and returns the key. */
export async function signIn(opts: SignInOptions = {}): Promise<string> {
  const clientId = await register()
  const remote = remoteSession()
  const why = opts.device ? '--device' : remote ? `${remote} is set` : opts.open !== false && !hasBrowser() ? 'there is no browser to open here' : null
  if (why) {
    opts.onDevice?.(why)
    return deviceSignIn(clientId, opts)
  }
  const state = b64url(randomBytes(16))
  const { verifier, challenge } = pkce()
  const cb = await listen(state, opts.timeoutMs ?? 300_000)
  try {
    const url = new URL(`${ISSUER}/oauth/authorize`)
    for (const [k, v] of Object.entries({
      response_type: 'code', client_id: clientId, redirect_uri: cb.redirectUri, state,
      code_challenge: challenge, code_challenge_method: 'S256', scope: 'read write', resource: ENDPOINT,
    })) url.searchParams.set(k, v)
    opts.onUrl?.(url.href)
    if (opts.open !== false && !openBrowser(url.href)) {
      cb.close()
      opts.onDevice?.('the browser did not open')
      return deviceSignIn(clientId, opts)
    }
    const r = await cb.result
    if ('error' in r) throw new Error(`Sekura sign-in: ${r.error}`)
    const tok = await post('/oauth/token', new URLSearchParams({
      grant_type: 'authorization_code', code: r.code, code_verifier: verifier,
      client_id: clientId, redirect_uri: cb.redirectUri, resource: ENDPOINT,
    }).toString(), 'application/x-www-form-urlencoded')
    const key = String(tok.access_token ?? '')
    if (!key) throw new Error(`${HOST} answered without a key`)
    return key
  } finally {
    cb.close()
  }
}
