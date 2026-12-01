import { chmodSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ENDPOINT, credentialsPath } from './catalogue.js'
import { writeConfig } from './writers.js'

export const QUOTE_TTL_MS = 15 * 60_000

export type CachedQuote = {
  quoteId: string
  op: string
  args: Record<string, unknown>
  confirmOperation: string
  confirmArguments: Record<string, unknown>
  amountCents: number | null
  price: string | null
  text: string
  savedAt: string
  expiresAt: string
}

export const CHECKOUT_LINK_TTL_MS = 24 * 60 * 60_000

export type SavedCheckoutCode = { code: string; saving: string | null; savedAt: string }

export type ServerState = { repository?: string; quotes?: Record<string, CachedQuote>; checkoutCodes?: Record<string, SavedCheckoutCode> }

type StateFile = { servers: Record<string, ServerState> }

export const statePath = (): string => join(dirname(credentialsPath()), 'state.json')

function readFile(): StateFile {
  try {
    const raw = JSON.parse(readFileSync(statePath(), 'utf8')) as { servers?: unknown }
    const servers = raw?.servers && typeof raw.servers === 'object' && !Array.isArray(raw.servers) ? raw.servers as Record<string, ServerState> : {}
    return { servers }
  } catch { return { servers: {} } }
}

function writeFile(s: StateFile): void {
  const p = statePath()
  mkdirSync(dirname(p), { recursive: true, mode: 0o700 })
  try { chmodSync(dirname(p), 0o700) } catch {}
  writeConfig(p, JSON.stringify(s, null, 2) + '\n', true)
}

const live = (quotes: Record<string, CachedQuote> | undefined, now: number): Record<string, CachedQuote> =>
  Object.fromEntries(Object.entries(quotes ?? {}).filter(([, q]) => q && Date.parse(q.expiresAt) > now))

const payable = (codes: Record<string, SavedCheckoutCode> | undefined, now: number): Record<string, SavedCheckoutCode> =>
  Object.fromEntries(Object.entries(codes ?? {}).filter(([, c]) => c && typeof c.code === 'string' && Date.parse(c.savedAt) + CHECKOUT_LINK_TTL_MS > now))

export function readState(endpoint: string = ENDPOINT): ServerState {
  const s = readFile().servers[endpoint]
  return s && typeof s === 'object' ? s : {}
}

export function updateState(change: (s: ServerState) => ServerState | void, endpoint: string = ENDPOINT): ServerState {
  const file = readFile()
  const current = file.servers[endpoint] && typeof file.servers[endpoint] === 'object' ? { ...file.servers[endpoint] } : {}
  const next = change(current) ?? current
  next.quotes = live(next.quotes, Date.now())
  if (!Object.keys(next.quotes).length) delete next.quotes
  next.checkoutCodes = payable(next.checkoutCodes, Date.now())
  if (!Object.keys(next.checkoutCodes).length) delete next.checkoutCodes
  if (Object.keys(next).length) file.servers[endpoint] = next
  else delete file.servers[endpoint]
  writeFile(file)
  return next
}

export const defaultRepository = (endpoint: string = ENDPOINT): string | null => {
  const r = readState(endpoint).repository
  return typeof r === 'string' && r ? r : null
}

export function setDefaultRepository(repository: string | null, endpoint: string = ENDPOINT): void {
  updateState((s) => { if (repository) s.repository = repository; else delete s.repository }, endpoint)
}

export function saveQuote(q: Omit<CachedQuote, 'savedAt' | 'expiresAt'> & { expiresAt?: string }, endpoint: string = ENDPOINT): CachedQuote {
  const now = Date.now()
  const saved: CachedQuote = { ...q, savedAt: new Date(now).toISOString(), expiresAt: q.expiresAt ?? new Date(now + QUOTE_TTL_MS).toISOString() }
  updateState((s) => { s.quotes = { ...(s.quotes ?? {}), [saved.quoteId]: saved } }, endpoint)
  return saved
}

export type QuoteLookup = { status: 'found'; quote: CachedQuote } | { status: 'expired'; quote: CachedQuote } | { status: 'unknown' }

export function findQuote(quoteId: string, endpoint: string = ENDPOINT): QuoteLookup {
  const q = readState(endpoint).quotes?.[quoteId]
  if (!q) return { status: 'unknown' }
  return Date.parse(q.expiresAt) > Date.now() ? { status: 'found', quote: q } : { status: 'expired', quote: q }
}

export function dropQuote(quoteId: string, endpoint: string = ENDPOINT): void {
  if (!readState(endpoint).quotes?.[quoteId]) return
  updateState((s) => { if (s.quotes) delete s.quotes[quoteId] }, endpoint)
}

export function saveCheckoutCode(planId: string, c: { code: string; saving: string | null }, endpoint: string = ENDPOINT): void {
  updateState((s) => { s.checkoutCodes = { ...(s.checkoutCodes ?? {}), [planId]: { code: c.code, saving: c.saving, savedAt: new Date().toISOString() } } }, endpoint)
}

export function checkoutCodeFor(planId: string, endpoint: string = ENDPOINT): { code: string; saving: string | null } | null {
  const c = payable(readState(endpoint).checkoutCodes, Date.now())[planId]
  return c ? { code: c.code, saving: typeof c.saving === 'string' ? c.saving : null } : null
}

export function dropCheckoutCode(planId: string, endpoint: string = ENDPOINT): void {
  if (!readState(endpoint).checkoutCodes?.[planId]) return
  updateState((s) => { if (s.checkoutCodes) delete s.checkoutCodes[planId] }, endpoint)
}
