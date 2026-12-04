import { Command } from 'commander'
import { readKey } from '../auth.js'
import { openLink } from '../open.js'
import { cliApi, getBilling, getPlans, isMissingRoute, isToolError, SignedOut, type Billing } from '../api.js'
import { KEY_GONE } from '../exit.js'
import { cardLines, cardsFingerprint, openableLink, paymentMethodsLink, planLines } from '../payment.js'
import { cross, dot, printJson, say, tick, waitFor } from '../ui.js'

export type BillingOptions = { open?: boolean; timeout?: string | number; intervalMs?: number; browser?: boolean; json?: boolean }

export type BillingPage = { link: string; what: 'portal' | 'card' | 'web' }

const stripeLink = (raw: unknown): string | null => (typeof raw === 'string' ? openableLink(raw)?.href ?? null : null)

export async function billingPage(key: string): Promise<BillingPage> {
  const web: BillingPage = { link: paymentMethodsLink(), what: 'web' }
  const old = (e: unknown): boolean => isMissingRoute(e) || isToolError(e, 'cli_sign_in_required')
  try {
    const link = stripeLink((await cliApi<{ url?: string }>(key, 'POST', '/billing/portal')).url)
    if (link) return { link, what: 'portal' }
  } catch (e) {
    if (old(e)) return web
    if (!isToolError(e, 'no_customer')) throw e
  }
  try {
    const link = stripeLink((await cliApi<{ url?: string }>(key, 'POST', '/billing/card')).url)
    return link ? { link, what: 'card' } : web
  } catch (e) {
    if (old(e)) return web
    throw e
  }
}

function sayCards(b: Billing, heading: string): void {
  const lines = cardLines(b)
  if (!lines.length) { say(`${dot} No saved card. Your first payment on a Stripe Checkout page saves the card you use there.`); return }
  say(`${tick} ${heading}`)
  for (const l of lines) say(`    ${l}`)
}

/** The active monthly plans by repository, from getPlans: what the cards
 *  pay for. One-time scans are not plans and are left out (Varsha's test,
 *  P6: four of them were listed under "Active plans"). A failed read is said
 *  and is not a failure of the command; the cards above it are already shown. */
async function sayPlans(key: string): Promise<void> {
  let lines: string[]
  try { lines = planLines((await getPlans(key)).plans ?? []) } catch (e) {
    say(`${cross} Could not list your plans: ${(e as Error).message}`)
    return
  }
  if (!lines.length) { say(`${dot} No monthly plans.`); return }
  say(`${tick} Monthly plans:`)
  for (const l of lines) say(`    ${l}`)
}

export async function runBilling(opts: BillingOptions = {}): Promise<number> {
  const key = readKey()
  if (!key) { say(`${cross} Not signed in here: run npx sekura@latest login first.`); return 4 }
  let before: Billing
  try { before = await getBilling(key) } catch (e) {
    say(`${cross} ${e instanceof SignedOut ? `${KEY_GONE} To sign in again, run npx sekura@latest login.` : `Sekura could not be asked: ${(e as Error).message}`}`)
    return 1
  }
  if (!opts.open) {
    if (opts.json) {
      let plans: unknown = []
      try { plans = (await getPlans(key)).plans ?? [] } catch { plans = [] }
      printJson({ cards: before.cards ?? [], plans })
      return 0
    }
    sayCards(before, 'Saved cards:'); await sayPlans(key); return 0
  }
  let page: BillingPage
  try { page = await billingPage(key) } catch (e) {
    say(`${cross} ${e instanceof SignedOut ? `${KEY_GONE} To sign in again, run npx sekura@latest login.` : `The card page could not be opened: ${(e as Error).message}`}`)
    return 1
  }
  const link = page.link
  const opened = openLink(link, { browser: opts.browser }).opened
  const where = page.what === 'card' ? 'Stripe\'s page for saving a card' : page.what === 'portal' ? 'your cards on Stripe' : 'your payment methods'
  if (opened) say(`${tick} Opened ${where} in the browser.`)
  else { say(`${dot} Open this link in a browser to add or change a card:`); say(`    ${link}`) }
  const was = cardsFingerprint(before)
  let now = before
  const minutes = Number(opts.timeout)
  const result = await waitFor('Waiting for your cards to change (Enter when you are done)', async () => {
    now = await getBilling(key)
    return cardsFingerprint(now) !== was
  }, { timeoutMs: (Number.isFinite(minutes) && minutes > 0 ? Math.min(minutes, 60) : 5) * 60_000, ...(opts.intervalMs ? { intervalMs: opts.intervalMs } : {}) })
  if (result !== 'done') {
    try { now = await getBilling(key) } catch { now = before }
  }
  sayCards(now, cardsFingerprint(now) !== was ? 'Your cards now:' : 'No change seen. Saved cards:')
  await sayPlans(key)
  return 0
}

export const billingCommand = new Command('billing')
  .description('Show your saved cards, masked, and your active plans; with --open, change the cards in the browser and show the new list.')
  .option('--open', 'open the page where cards are added or changed, then wait for the change')
  .option('--timeout <minutes>', 'how long to wait with --open', '5')
  .option('--no-browser', 'print the link instead of opening it')
  .option('--json', 'print the saved cards and plans as JSON on stdout')
  .action(async (opts: BillingOptions) => { process.exitCode = await runBilling(opts) })
