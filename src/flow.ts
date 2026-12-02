import { randomBytes } from 'node:crypto'
import { readKey } from './auth.js'
import { call, getPlans, paymentRequiredOf, tools, type Json, type PaymentChoice, type PaymentOption, type Plan, type Quote, type Reply, type ScanDetail, type Started } from './api.js'
import { EXIT, Exit, SIGN_IN_HINT } from './exit.js'
import { openLink, type Opened } from './open.js'
import { checkoutCodeLine, checkoutCodeOf, openableLink, paymentState, type CheckoutCode, type PaymentState } from './payment.js'
import { dropCheckoutCode, dropQuote, findQuote, saveCheckoutCode, saveQuote, type CachedQuote } from './state.js'
import { select, ask, dot, interactive, printJson, say, tick, waitFor } from './ui.js'

export function requireKey(): string {
  const key = readKey()
  if (!key) throw new Exit(EXIT.notSignedIn, `Not signed in here: ${SIGN_IN_HINT} first.`)
  return key
}

export type ConfirmFlags = {
  yes?: boolean
  quote?: boolean
  confirm?: string
  maxPrice?: string | number
  card?: string
  json?: boolean
}

export type Agreed = {
  kind: 'agreed'
  how: 'asked' | 'confirm-flag' | 'yes-flag'
  confirmOperation: string
  confirmArguments: Json
  amountCents: number | null
  quoteId: string | null
  quote: Quote | null
}

export type Quoted = { kind: 'quoted'; cached: CachedQuote }

/** The server answered with no confirm step: a plan already cancelled, a
 *  scan already stopped. Its words are shown and nothing is asked. */
export type Answered = { kind: 'answered'; quote: Quote }

export type Outcome = Agreed | Quoted | Answered

export type QuoteRequest = {
  op: string
  args: Json
  fetch: () => Promise<Reply<Quote>>
  flags?: ConfirmFlags
  command?: string
  question?: string
  sayQuote?: (text: string) => void
  /** What a No leaves as it was: "Nothing was started or charged." unless
   *  the command cancels something. */
  nothing?: string
}

/** True when the answer has a step to confirm. A preview of a plan already
 *  cancelled carries none (data.alreadyCancelled, no confirmOperation), and
 *  asking "Cancel the plan?" over it ended, on Yes, in "Cannot destructure
 *  property 'confirm' of 'args' as it is undefined" (Varsha's 0.5.20 test,
 *  1 December 2026, bug 15). */
export const hasConfirmStep = (q: Partial<Quote> | null | undefined): boolean =>
  !!q && typeof q.confirmOperation === 'string' && !!q.confirmOperation && !!q.confirmArguments && typeof q.confirmArguments === 'object'

const usd = (cents: number): string => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`

export const amountOf = (q: { amountCents?: unknown }): number | null =>
  typeof q.amountCents === 'number' && Number.isFinite(q.amountCents) ? q.amountCents : null

export const needsAgreement = (q: Quote): boolean => !!q.disclosure || (amountOf(q) ?? 0) > 0

export function maxPriceCents(raw: string | number | undefined): number | null {
  if (raw === undefined || raw === null || raw === '') return null
  const n = Number(String(raw).replace(/^\$/, ''))
  if (!Number.isFinite(n) || n < 0) throw new Exit(EXIT.error, `--max-price takes an amount in US dollars, such as 10; ${raw} is not one.`)
  return Math.round(n * 100)
}

const payable = (o: PaymentOption): o is PaymentOption & { payment: PaymentChoice } =>
  !!o.payment && (o.method === 'saved_card' || o.method === 'subscription')

function paymentFromFlag(q: Quote, card: string | undefined): PaymentChoice | undefined {
  const options = q.paymentOptions ?? []
  const subscription = options.find((o) => o.method === 'subscription' && o.payment)
  if (subscription?.payment) return subscription.payment
  if (!card) return undefined
  if (card === 'default') {
    const d = options.find((o) => o.method === 'saved_card' && o.isDefault) ?? options.find((o) => o.method === 'saved_card')
    if (!d?.payment) throw new Exit(EXIT.error, 'There is no saved card to charge; leave --card out to pay on a Stripe Checkout page.')
    return d.payment
  }
  const named = options.find((o) => o.method === 'saved_card' && (o.card === card || o.last4 === card))
  if (!named?.payment) throw new Exit(EXIT.error, `${card} is not one of the saved cards this quote lists.`)
  return named.payment
}

async function askPayment(q: Quote, flagged: string | undefined): Promise<PaymentChoice | undefined> {
  const fromFlag = paymentFromFlag(q, flagged)
  if (fromFlag) return fromFlag
  const options = (q.paymentOptions ?? []).filter((o) => payable(o) || o.method === 'checkout')
  if (!options.some(payable)) return undefined
  const picked = await select<PaymentChoice | null>({
    message: 'How do you want to pay?',
    choices: options.map((o) => ({
      name: payable(o) ? `${o.masked ?? o.label ?? 'the saved card'}${o.isDefault ? ' (default)' : ''}` : 'Pay on a Stripe Checkout page in your browser',
      value: payable(o) ? o.payment : null,
    })),
  })
  return picked ?? undefined
}

const withPayment = (args: Json, payment: PaymentChoice | undefined): Json => (payment ? { ...args, payment } : args)

function cacheQuote(req: QuoteRequest, q: Quote): CachedQuote {
  return saveQuote({
    quoteId: typeof q.quoteId === 'string' && q.quoteId.length <= 64 ? q.quoteId : `q_${randomBytes(9).toString('base64url')}`,
    op: req.op,
    args: req.args,
    confirmOperation: q.confirmOperation,
    confirmArguments: q.confirmArguments,
    amountCents: amountOf(q),
    price: typeof q.price === 'string' ? q.price : null,
    text: q.text,
    ...(typeof q.quoteExpiresAt === 'string' ? { expiresAt: q.quoteExpiresAt } : {}),
  })
}

export async function confirmQuote(req: QuoteRequest): Promise<Outcome> {
  const flags = req.flags ?? {}
  const again = req.command ? `${req.command} --quote` : 'the same command with --quote'
  if (flags.confirm) {
    // The payment is part of the quote: --card given here was ignored, and the
    // confirm went to Checkout with no word (Claude's run of the customer flow,
    // 1 December 2026). Refused, so the person knows where it goes.
    if (flags.card) throw new Exit(EXIT.error, `--card goes with --quote: the payment is part of the quote. Run ${again} --card ${flags.card}, then --confirm the new quote. Nothing was started.`)
    const found = findQuote(flags.confirm)
    if (found.status === 'unknown') throw new Exit(EXIT.error, `There is no quote ${flags.confirm} saved here. Run ${again} to get one.`)
    if (found.status === 'expired') throw new Exit(EXIT.error, `Quote ${flags.confirm} expired at ${found.quote.expiresAt}; a quote holds for 15 minutes. Run ${again} for a new one. Nothing was started.`)
    if (found.quote.op !== req.op) throw new Exit(EXIT.error, `Quote ${flags.confirm} is for ${found.quote.op}, not ${req.op}. Nothing was started.`)
    const max = maxPriceCents(flags.maxPrice)
    if (max !== null && (found.quote.amountCents ?? 0) > max) throw new Exit(EXIT.declined, `Quote ${flags.confirm} is ${usd(found.quote.amountCents ?? 0)}, above --max-price ${usd(max)}. Nothing was started.`)
    return { kind: 'agreed', how: 'confirm-flag', confirmOperation: found.quote.confirmOperation, confirmArguments: found.quote.confirmArguments, amountCents: found.quote.amountCents, quoteId: found.quote.quoteId, quote: null }
  }

  const { data: q } = await req.fetch()
  const amount = amountOf(q)
  const show = req.sayQuote ?? ((text: string) => { say(); for (const l of text.split('\n')) say(`  ${l}`); say() })
  // No step to confirm: the answer is the whole of it, and there is no
  // question to ask (bug 15).
  if (!hasConfirmStep(q)) {
    if (flags.json) printJson(q)
    else show(q.text)
    return { kind: 'answered', quote: q }
  }
  // A No to a cancel said "Nothing was started or charged." (Varsha's 0.5.20
  // test, bug 16): the command names what it leaves as it was.
  const nothing = req.nothing ?? 'Nothing was started or charged.'

  if (flags.quote) {
    const payment = paymentFromFlag(q, flags.card)
    const cached = cacheQuote(req, { ...q, confirmArguments: withPayment(q.confirmArguments, payment) })
    if (flags.json) printJson({ quoteId: cached.quoteId, op: cached.op, confirmOperation: cached.confirmOperation, confirmArguments: cached.confirmArguments, amountCents: cached.amountCents, price: cached.price, expiresAt: cached.expiresAt, text: cached.text })
    else {
      show(q.text)
      say(`${dot} Quote ${cached.quoteId}, good until ${cached.expiresAt}. ${nothing}`)
      say(`  To start exactly this: ${req.command ?? 'the same command'} --confirm ${cached.quoteId}`)
    }
    return { kind: 'quoted', cached }
  }

  show(q.text)

  if (flags.yes) {
    const max = maxPriceCents(flags.maxPrice)
    if (needsAgreement(q)) {
      if (max === null) throw new Exit(EXIT.agreementRequired, `--yes alone does not start anything paid or authorized. Read the quote above, then run ${again} and --confirm <quoteId>, or add --max-price <usd> to --yes. Nothing was started.`)
      if ((amount ?? 0) > max) throw new Exit(EXIT.declined, `The price is ${usd(amount ?? 0)}, above --max-price ${usd(max)}. Nothing was started.`)
    }
    return { kind: 'agreed', how: 'yes-flag', confirmOperation: q.confirmOperation, confirmArguments: withPayment(q.confirmArguments, paymentFromFlag(q, flags.card)), amountCents: amount, quoteId: null, quote: q }
  }

  if (!interactive()) throw new Exit(EXIT.agreementRequired, `There is no terminal to agree in, so nothing was started. Run ${again}, agree to the quote it prints, then run it with --confirm <quoteId>.`)

  const payment = await askPayment(q, flags.card)
  const agreed = await ask(req.question ?? 'Do you agree?', { default: false, short: 'Do you agree?' })
  if (!agreed) throw new Exit(EXIT.declined, nothing)
  return { kind: 'agreed', how: 'asked', confirmOperation: q.confirmOperation, confirmArguments: withPayment(q.confirmArguments, payment), amountCents: amount, quoteId: null, quote: q }
}

export type PaymentWait = { result: 'done' | 'skipped' | 'timeout'; state: PaymentState; plan: Plan | undefined }

export type WaitOptions = { timeoutMs?: number; intervalMs?: number; message?: string | (() => string) }

export async function planById(key: string, planId: string): Promise<Plan | undefined> {
  return (await getPlans(key)).plans.find((p) => p.id === planId)
}

/** How often a payment is asked about, and how long a payment that has
 *  landed waits for its scan to show before the terminal says so anyway. The
 *  terminal waited for the scan, not the payment, and noticed a paid Checkout
 *  about a minute late (Varsha's test, R3). */
export const PAYMENT_POLL = { intervalMs: 2000, scanGraceMs: 15_000 }

export async function waitForPayment(key: string, planId: string, start: Plan | undefined, opts: WaitOptions = {}): Promise<PaymentWait> {
  let last: Plan | undefined = start
  let state: PaymentState = { kind: 'waiting' }
  let cancelledSeen = 0
  let paidAt: number | null = null
  const m = opts.message ?? 'Complete the payment in your browser; this continues by itself (Enter stops waiting)'
  const waiting = typeof m === 'function' ? m : () => m
  const result = await waitFor(() => (paidAt ? 'Payment received. Starting the scan…' : waiting()), async () => {
    last = await planById(key, planId)
    state = paymentState(start, last)
    if (state.kind === 'cancelled') return ++cancelledSeen >= 2
    cancelledSeen = 0
    if (state.kind === 'paid') {
      paidAt ??= Date.now()
      return Date.now() - paidAt >= PAYMENT_POLL.scanGraceMs
    }
    return state.kind === 'started'
  }, { ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}), intervalMs: opts.intervalMs ?? PAYMENT_POLL.intervalMs })
  return { result, state: state as PaymentState, plan: last }
}

export type StartOptions = WaitOptions & { browser?: boolean; quoteId?: string | null; sayLink?: (opened: Opened, url: URL, code: CheckoutCode | null) => void }

export type StartOutcome =
  | { kind: 'started'; text: string; data: Started; scanId: string | null; planId: string | null }
  | { kind: 'paid-started'; scanId: string; scanStatus: string; plan: Plan | undefined; planId: string; checkoutUrl: string }
  | { kind: 'paid'; plan: Plan | undefined; planId: string; checkoutUrl: string }
  | { kind: 'payment-cancelled'; plan: Plan | undefined; planId: string; checkoutUrl: string }
  | { kind: 'payment-pending'; why: 'skipped' | 'timeout' | 'no-plan'; planId: string | null; checkoutUrl: string }

/** A Checkout link is long, and wrapped by the terminal it ran back to the
 *  left edge (Varsha's test, R3). Opened, it is not printed; otherwise it
 *  gets a line of its own, never broken. */
export const sayCheckout = (opened: Opened, url: URL, code: CheckoutCode | null = null): void => {
  if (opened.opened) say(`${tick} Opened Stripe Checkout in your browser.`)
  else { say(`${dot} Open this link in a browser to pay:`); say(`    ${url.href}`) }
  if (code) say(`${dot} ${checkoutCodeLine(code)}`)
}

const settled = (o: StartOutcome): boolean => o.kind === 'paid-started' || o.kind === 'paid' || o.kind === 'payment-cancelled'

async function waitedOutcome(key: string, planId: string, checkoutUrl: string, opts: StartOptions): Promise<StartOutcome> {
  let start: Plan | undefined
  try { start = await planById(key, planId) } catch { start = undefined }
  const w = await waitForPayment(key, planId, start, opts)
  if (w.state.kind === 'started') return { kind: 'paid-started', scanId: w.state.scanId, scanStatus: w.state.scanStatus, plan: w.plan, planId, checkoutUrl }
  if (w.result === 'done' && w.state.kind === 'cancelled') return { kind: 'payment-cancelled', plan: w.plan, planId, checkoutUrl }
  if (w.state.kind === 'paid') return { kind: 'paid', plan: w.plan, planId, checkoutUrl }
  return { kind: 'payment-pending', why: w.result === 'skipped' ? 'skipped' : 'timeout', planId, checkoutUrl }
}

export async function startWithPayment(key: string, op: string, args: Json, opts: StartOptions = {}): Promise<StartOutcome> {
  let reply: Reply<Started>
  try {
    reply = await call<Started>(key, op, args)
  } catch (e) {
    const due = paymentRequiredOf(e)
    if (!due) throw e
    if (opts.quoteId) dropQuote(opts.quoteId)
    const url = openableLink(due.checkoutUrl)
    if (!url) throw new Exit(EXIT.error, `Sekura answered with a payment link this CLI does not open: ${due.checkoutUrl}`)
    const planId = typeof due.planId === 'string' && due.planId ? due.planId : null
    const code = checkoutCodeOf(due, e instanceof Error ? e.message : '')
    if (code && planId) saveCheckoutCode(planId, code)
    const opened = openLink(url.href, { browser: opts.browser })
    if (!opened.opened && !interactive()) {
      throw new Exit(EXIT.paymentNeedsBrowser, `Payment needs a browser. Open this link to pay; the scan starts once it is paid: ${url.href}${code ? `\n  ${checkoutCodeLine(code)}` : ''}${planId ? `\n  To wait for it here: npx sekura@latest pay --plan ${planId}` : ''}`, { checkoutUrl: url.href, planId, ...(code ? { promoCode: code.code } : {}) })
    }
    ;(opts.sayLink ?? sayCheckout)(opened, url, code)
    if (!planId) return { kind: 'payment-pending', why: 'no-plan', planId: null, checkoutUrl: url.href }
    const outcome = await waitedOutcome(key, planId, url.href, opts)
    if (code && settled(outcome)) dropCheckoutCode(planId)
    return outcome
  }
  if (opts.quoteId) dropQuote(opts.quoteId)
  const { data } = reply
  return { kind: 'started', text: reply.text, data, scanId: typeof data.scanId === 'string' ? data.scanId.replace(/^ss-/i, '') : null, planId: typeof data.planId === 'string' ? data.planId : null }
}

export function exitCodeOfStart(o: StartOutcome): number {
  switch (o.kind) {
    case 'started': case 'paid-started': case 'paid': return EXIT.done
    case 'payment-cancelled': return EXIT.declined
    case 'payment-pending': return EXIT.stoppedWaiting
  }
}

export const SCAN_TERMINAL = new Set(['done', 'failed', 'cancelled', 'expired'])

export const scanFinished = (status: string | undefined): boolean => !!status && SCAN_TERMINAL.has(status)

/** How long a scan is watched. A typical scan takes 35 to 40 minutes, and a
 *  long one more than an hour; an hour's watch, and a stray Enter, ended the
 *  first-scan watch before the scan did, and the report was never saved
 *  (Varsha's 0.5.20 test, 1 December 2026, bug 6). Two hours covers the
 *  longest scan seen so far with room to spare. */
export const SCAN_WATCH_MS = 120 * 60_000

export type ScanWatch = { result: 'done' | 'skipped' | 'timeout'; detail: ScanDetail | null; status: string | null }

export async function watchScan(key: string, scanId: string, opts: WaitOptions & { onStatus?: (status: string, detail: ScanDetail) => void } = {}): Promise<ScanWatch> {
  let detail: ScanDetail | null = null
  let seen: string | null = null
  // The state is part of the one spinner line, updated in place.
  const message = opts.message ?? (() => `Scan ${scanId} is ${seen?.replace(/_/g, ' ') ?? 'starting'} (Enter stops watching; the scan carries on)`)
  const result = await waitFor(message, async () => {
    detail = (await tools.getScan(key, { scanId })).data
    const status = String(detail.scan?.status ?? '')
    if (status && status !== seen) { seen = status; opts.onStatus?.(status, detail) }
    return scanFinished(status)
  }, { timeoutMs: opts.timeoutMs ?? SCAN_WATCH_MS, intervalMs: opts.intervalMs ?? 5000 })
  return { result, detail: detail as ScanDetail | null, status: seen }
}

