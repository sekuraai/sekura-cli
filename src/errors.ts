import { createRequire } from 'node:module'
import { HOST, SUPPORT } from './catalogue.js'

/** The CLI by name and version, on every request it sends to Sekura. The
 *  server marks a refusal as isError only for a client it knows is this CLI;
 *  without the header a 409 came back as an ordinary answer with ok: false,
 *  and a CLI that looked only at isError read a refusal as a quote (the
 *  coordinator's note on Varsha's 0.5.20 test, 1 December 2026). */
export const USER_AGENT = `sekura-cli/${(createRequire(import.meta.url)('../package.json') as { version: string }).version}`

/** The headers of a request with the user-agent added; a plain object stays
 *  a plain object, so a caller that reads init.headers still can. */
export function withAgent(init: RequestInit): RequestInit {
  const h = init.headers
  if (h instanceof Headers) { const copy = new Headers(h); copy.set('user-agent', USER_AGENT); return { ...init, headers: copy } }
  if (Array.isArray(h)) return { ...init, headers: [...h.filter(([k]) => k.toLowerCase() !== 'user-agent'), ['user-agent', USER_AGENT]] }
  return { ...init, headers: { ...(h ?? {}), 'user-agent': USER_AGENT } }
}

export const unreachable = (): string => `${HOST} could not be reached. Check your internet connection and try again.`

export const serverTrouble = (status: number): string => `${HOST} had a problem answering (HTTP ${status}). Try again in a minute; if it keeps happening, write to ${SUPPORT}.`

export const REQUEST_TIMEOUT_MS = 25_000

export const timed = (init: RequestInit, timeoutMs: number = REQUEST_TIMEOUT_MS): RequestInit =>
  withAgent(init.signal ? init : { ...init, signal: AbortSignal.timeout(timeoutMs) })

export async function reach(url: string, init: RequestInit): Promise<Response> {
  try { return await fetch(url, timed(init)) } catch { throw new Error(unreachable()) }
}

export function refusal(data: Record<string, unknown>, status: number): string {
  // A 5xx that names its reason says it: "GitHub is not answering sign-ins just
  // now" tells the person to wait a minute, where "had a problem answering
  // (HTTP 503)" read as Sekura being down (Varsha's v5 test, 30 November 2026).
  if (status >= 500) {
    const why = typeof data.error_description === 'string' ? data.error_description.trim() : ''
    return why ? `${HOST}: ${why.replace(/\.$/, '')} (HTTP ${status}). If it keeps happening, write to ${SUPPORT}.` : serverTrouble(status)
  }
  const why = typeof data.error_description === 'string' ? data.error_description : typeof data.error === 'string' ? data.error : `HTTP ${status}`
  return `${HOST} refused the sign-in: ${why}. Run the command again; if it keeps happening, write to ${SUPPORT}.`
}
