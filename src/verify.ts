// Is the Sekura MCP server answering? A keyless GET to the endpoint is a 401
// in JSON (the server asks for a sign-in), and the protected-resource
// document beside it is a 200. Anything else means the address this
// installer wrote will not connect, which the person should hear now rather
// than from their tool later.

import { ENDPOINT } from './catalogue.js'

export type Verdict = { ok: true; detail: string } | { ok: false; detail: string }

export async function verifyEndpoint(endpoint = ENDPOINT, timeoutMs = 8000): Promise<Verdict> {
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), timeoutMs)
  try {
    const r = await fetch(endpoint, { method: 'GET', headers: { accept: 'application/json' }, signal: ctl.signal, redirect: 'manual' })
    const type = r.headers.get('content-type') || ''
    // The check sends no key on purpose, so a 401 says only that the server is
    // there. Worded as the 401 itself, it printed "as it should before you
    // sign in" straight after "Signed in to Sekura" (29 November 2026), and
    // read as the sign-in having failed. The key was proved by that sign-in.
    if (r.status === 401 && type.includes('json')) return { ok: true, detail: `${endpoint} is reachable` }
    if (r.status === 200) return { ok: true, detail: `${endpoint} answers 200` }
    return { ok: false, detail: `${endpoint} answered ${r.status} ${type || ''}`.trim() }
  } catch (e) {
    return { ok: false, detail: `${endpoint} could not be reached: ${(e as Error).message}` }
  } finally {
    clearTimeout(timer)
  }
}
