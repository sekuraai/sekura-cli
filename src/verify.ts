// Is the Sekura MCP server answering? A keyless GET to the endpoint is a 401
// in JSON (the server asks for a sign-in), and the protected-resource
// document beside it is a 200. Anything else means the address this
// installer wrote will not connect, which the person should hear now rather
// than from their tool later.

import { ENDPOINT } from './catalogue.js'
import { unreachable, withAgent } from './errors.js'

export type Verdict = { ok: true; detail: string } | { ok: false; detail: string }

async function verifyWithKey(endpoint: string, key: string, signal: AbortSignal): Promise<Verdict> {
  const r = await fetch(endpoint, withAgent({
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    signal,
    redirect: 'manual',
  }))
  if (r.status === 200) return { ok: true, detail: `Connected to ${new URL(endpoint).host}` }
  if (r.status === 401) return { ok: false, detail: `${endpoint} answers, but no longer takes your saved key: run npx sekura@latest login` }
  if (r.status === 403) return { ok: false, detail: `${endpoint} answers, but refuses your key (HTTP 403); run npx sekura@latest doctor` }
  return { ok: false, detail: `${endpoint} answered HTTP ${r.status}, not the Sekura server; check the address, or try again in a minute` }
}

export async function verifyEndpoint(endpoint = ENDPOINT, timeoutMs = 8000, key?: string | null): Promise<Verdict> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    if (key) return await verifyWithKey(endpoint, key, ctl.signal)
    const r = await fetch(endpoint, withAgent({ method: 'GET', headers: { accept: 'application/json' }, signal: ctl.signal, redirect: 'manual' }))
    const type = r.headers.get('content-type') || ''
    if (r.status === 401 && type.includes('json')) return { ok: true, detail: `${endpoint} answers and asks for a key, as it should` }
    if (r.status === 200) return { ok: true, detail: `${endpoint} answers 200` }
    return { ok: false, detail: `${endpoint} answered HTTP ${r.status}, not the Sekura server; check the address, or try again in a minute` }
  } catch {
    return { ok: false, detail: `${endpoint}: ${unreachable()}` }
  } finally {
    clearTimeout(timer)
  }
}
