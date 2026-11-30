import { ENDPOINT } from './catalogue.js'
import type { Billing, Plan, SavedCard } from './api.js'

export const SEKURA_ORIGIN = new URL(ENDPOINT).origin

const OPENABLE_HOSTS = new Set(['checkout.stripe.com', 'billing.stripe.com', new URL(ENDPOINT).host])

export function openableLink(raw: string): URL | null {
  let url: URL
  try { url = new URL(raw) } catch { return null }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null
  return OPENABLE_HOSTS.has(url.host) ? url : null
}

export const paymentMethodsLink = (): string => `${SEKURA_ORIGIN}/app/payment-methods`

export const scanLink = (scanId: string): string => `${SEKURA_ORIGIN}/app/scans/${encodeURIComponent(scanId.startsWith('ss-') ? scanId : `ss-${scanId}`)}`

export type PaymentState =
  | { kind: 'waiting' }
  | { kind: 'paid' }
  | { kind: 'started'; scanId: string; scanStatus: string }
  | { kind: 'cancelled' }

const newScanOf = (start: Plan | undefined, now: Plan) =>
  now.lastScan && now.lastScan.id !== start?.lastScan?.id ? now.lastScan : null

export function paymentState(start: Plan | undefined, now: Plan | undefined): PaymentState {
  if (!now) return start ? { kind: 'cancelled' } : { kind: 'waiting' }
  if (now.status === 'active') {
    const scan = newScanOf(start, now)
    if (scan) return { kind: 'started', scanId: scan.id, scanStatus: scan.status }
    const backAsItWas = start?.status === 'pending' && (start.pendingFrom === 'rerun' || start.pendingFrom === 'upgrade') && !now.nextRunAt && !now.pendingFrom
    return backAsItWas && start.plan === now.plan ? { kind: 'cancelled' } : { kind: 'paid' }
  }
  if (now.status === 'pending' && start?.selected && !now.selected) return { kind: 'cancelled' }
  if (now.status === 'canceled') return { kind: 'cancelled' }
  return { kind: 'waiting' }
}

export const cardLines = (b: Billing): string[] =>
  (b.cards ?? []).map((c: SavedCard) => `${c.masked}${c.isDefault ? '  (default)' : ''}`)

export const cardsFingerprint = (b: Billing): string =>
  (b.cards ?? []).map((c) => `${c.masked}:${c.isDefault ? 1 : 0}`).join('|')

// The names a user reads for a plan, keyed by the tier id the server sends,
// which stays as it is (26 November 2026 pricing). 'plus' is retired but
// still held by some accounts, so it reads as "Your monthly plan" rather than by
// its old name. A row's `plan` is 'always' for every monthly tier, so the
// tier is read first: by `plan` alone a More frequently plan reads as Weekly.
const TIER_NAMES: Readonly<Record<string, string>> = { once: 'One-time scan', free: 'First scan (free)', always: 'Weekly', pro: 'More frequently', plus: 'Your monthly plan' }

/** A monthly plan's name, or undefined for a one-time scan. */
export function monthlyName(p: Plan | undefined): string | undefined {
  if (!p) return undefined
  const tier = p.tier ?? p.plan
  if (tier && TIER_NAMES[tier] && tier !== 'once' && tier !== 'free') return TIER_NAMES[tier]
  return p.plan === 'always' ? 'Your monthly plan' : undefined
}

const day = (iso: string): string => {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
}

/** One line per active monthly plan: "owner/repo · Weekly · on demand".
 *  A one-time scan's row is active too, but it is not a plan. */
export function planLines(plans: Plan[]): string[] {
  return plans.filter((p) => p.status === 'active' && monthlyName(p)).map((p) => {
    const repo = p.owner && p.name ? `${p.owner}/${p.name}` : p.id
    const parts = [repo, monthlyName(p)!]
    if (p.schedule?.description) parts.push(p.schedule.description)
    if (p.canceledAt) parts.push(p.currentPeriodEnd ? `cancelled, ends ${day(p.currentPeriodEnd)}` : 'cancelled')
    return parts.join(' · ')
  })
}
