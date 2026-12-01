import { HOST, SUPPORT } from './catalogue.js'

export const unreachable = (): string => `${HOST} could not be reached. Check your internet connection and try again.`

export const serverTrouble = (status: number): string => `${HOST} had a problem answering (HTTP ${status}). Try again in a minute; if it keeps happening, write to ${SUPPORT}.`

export const REQUEST_TIMEOUT_MS = 25_000

export const timed = (init: RequestInit, timeoutMs: number = REQUEST_TIMEOUT_MS): RequestInit =>
  init.signal ? init : { ...init, signal: AbortSignal.timeout(timeoutMs) }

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
