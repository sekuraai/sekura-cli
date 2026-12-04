import { Command } from 'commander'
import { readKey } from '../auth.js'
import { SignedOut, type Plan } from '../api.js'
import { KEY_GONE } from '../exit.js'
import { planById, sayCheckout, waitForPayment } from '../flow.js'
import { openLink } from '../open.js'
import { checkoutCodeLine, monthlyName, openableLink, scanLink, type PaymentState } from '../payment.js'
import { checkoutCodeFor, dropCheckoutCode } from '../state.js'
import { cross, dot, say, tick } from '../ui.js'
import { abandonPayment, offerAbandon, sayAbandoned } from './shared.js'

export type PayOptions = { plan?: string; timeout?: string | number; open?: boolean; intervalMs?: number; abandon?: boolean }

export const PAY_EXIT = { started: 0, paid: 0, notSignedIn: 4, cancelled: 3, timeout: 2, badLink: 1 } as const

const planName = (p: Plan | undefined): string => (p?.owner && p?.name ? `${p.owner}/${p.name}` : 'the repository')

const minutes = (raw: string | number | undefined, fallback: number): number => {
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.min(n, 60) : fallback
}

function sayOutcome(state: PaymentState, plan: Plan | undefined): void {
  const repo = planName(plan)
  if (state.kind === 'started') {
    // Until 27 November 2026 this line printed a retired plan name for
    // 'always' and named no plan at all for 'pro' (payment.ts has the names).
    const monthly = monthlyName(plan)
    const what = monthly ? `${monthly} is on for ${repo}, and its first scan` : `The scan of ${repo}`
    say(`${tick} Payment received. ${what} has started: scan id ${state.scanId} (${state.scanStatus}).`)
    say(`  ${scanLink(state.scanId)}`)
  } else if (state.kind === 'paid') {
    say(`${tick} Payment received for ${repo}. The scan starts within a few minutes: npx sekura@latest scans`)
  } else if (state.kind === 'cancelled') {
    say(`${cross} Checkout was closed without paying, so nothing was charged and ${repo} is back to how it was.`)
  }
}

export async function runAbandon(planId: string | undefined): Promise<number> {
  const key = readKey()
  if (!key) { say(`${cross} Not signed in here: run npx sekura@latest login first.`); return PAY_EXIT.notSignedIn }
  if (!planId) { say(`${cross} --abandon needs --plan <id>: the plan the payment was for.`); return PAY_EXIT.badLink }
  const result = await abandonPayment(key, planId)
  sayAbandoned(result)
  return result === 'abandoned' || result === 'paid' || result === 'not-pending' ? PAY_EXIT.paid : PAY_EXIT.badLink
}

export async function runPay(link: string | undefined, opts: PayOptions = {}): Promise<number> {
  if (opts.abandon) return runAbandon(opts.plan)
  // `pay --plan <id>` alone waits on a payment already open in the browser.
  // The printed "To wait for it again" command carried the whole Checkout
  // link, unquoted, and wrapped over three lines; pasted, zsh ran the link
  // and --plan as commands of their own (Varsha's test v5, 30 November 2026).
  if (!link && !opts.plan) { say(`${cross} Give the plan id Sekura answered with: npx sekura@latest pay --plan <id>`); return PAY_EXIT.badLink }
  const code = opts.plan ? checkoutCodeFor(opts.plan) : null
  if (link) {
    const url = openableLink(link)
    if (!url) {
      say(`${cross} Not a Stripe Checkout or Sekura link, so it was not opened: ${link}`)
      return PAY_EXIT.badLink
    }
    sayCheckout(openLink(url.href, { browser: opts.open !== false }), url, code)
  } else if (code) {
    say(`${dot} ${checkoutCodeLine(code)}`)
  }
  const key = readKey()
  if (!opts.plan || !key) {
    say(`${dot} ${key ? 'No plan id was given' : 'Not signed in here (npx sekura@latest login)'}, so this terminal cannot tell when the payment lands. After paying: npx sekura@latest plans`)
    return PAY_EXIT.notSignedIn
  }
  const planId = opts.plan
  let start: Plan | undefined
  try { start = await planById(key, planId) } catch (e) {
    if (e instanceof SignedOut) { say(`${cross} ${KEY_GONE} To sign in again, run npx sekura@latest login.`); return PAY_EXIT.notSignedIn }
  }
  const { result, state: final, plan: last } = await waitForPayment(key, planId, start, { timeoutMs: minutes(opts.timeout, 9) * 60_000, ...(opts.intervalMs ? { intervalMs: opts.intervalMs } : {}) })
  if (result === 'done' || final.kind === 'paid') {
    dropCheckoutCode(planId)
    sayOutcome(final, last)
    return final.kind === 'cancelled' ? PAY_EXIT.cancelled : PAY_EXIT.started
  }
  if (result === 'skipped') {
    const abandoned = await offerAbandon(key, planId)
    if (abandoned === 'abandoned') return PAY_EXIT.cancelled
    if (abandoned === 'paid') return PAY_EXIT.paid
  }
  say(`${dot} ${result === 'skipped' ? 'Stopped waiting' : 'No payment yet'}. The Checkout link stays valid for 24 hours; the scan starts as soon as it is paid. To check: npx sekura@latest plans`)
  return PAY_EXIT.timeout
}

export const payCommand = new Command('pay')
  .description('Wait until a payment lands: give the plan id, and the Checkout link to open it in your browser.')
  .argument('[checkout-link]', 'the Checkout link Sekura answered with, to open (optional)')
  .option('--plan <id>', 'the plan id from the same answer, to wait on')
  .option('--timeout <minutes>', 'how long to wait', '9')
  .option('--no-open', 'print the link instead of opening it')
  .option('--abandon', 'cancel the payment that --plan is waiting on, so you can ask again; nothing is charged')
  .action(async (link: string | undefined, opts: PayOptions) => { process.exitCode = await runPay(link, opts) })
