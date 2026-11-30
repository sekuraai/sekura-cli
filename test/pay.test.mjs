import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-pay-home-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
process.env.XDG_CONFIG_HOME = join(HOME, '.config')
delete process.env.SEKURA_ENDPOINT

const KEY = 'sek_live_PayTestKey0123456789abcdWXYZ'
let plansSeq = []
let billingSeq = []
const asked = []
let cliRoutes = null
globalThis.fetch = async (url, init = {}) => {
  const path = new URL(String(url)).pathname
  if (path.startsWith('/api/cli/v1/')) {
    asked.push(path)
    const answer = cliRoutes?.[path.slice('/api/cli/v1'.length)]
    return new Response(JSON.stringify(answer?.body ?? { ok: false }), { status: answer?.status ?? 404, headers: { 'content-type': 'application/json' } })
  }
  const body = init.body ? JSON.parse(init.body) : null
  const tool = body?.params?.name
  asked.push(tool)
  const next = (seq) => (seq.length > 1 ? seq.shift() : seq[0])
  const data = tool === 'getPlans' ? { plans: next(plansSeq) } : tool === 'getBilling' ? next(billingSeq) : {}
  return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'prose' }], structuredContent: data } }), { status: 200, headers: { 'content-type': 'application/json' } })
}

let said = ''
const write = process.stderr.write.bind(process.stderr)
process.stderr.write = (s, ...rest) => { said += String(s); return write(s, ...rest) }

const { runPay, PAY_EXIT } = await import('../dist/commands/pay.js')
const { runBilling } = await import('../dist/commands/billing.js')
const { paymentState, openableLink, scanLink, cardLines } = await import('../dist/payment.js')

const CHECKOUT = 'https://checkout.stripe.com/c/pay/cs_test_a1b2c3'
const pending = { id: 'plan_1', owner: 'acme', name: 'api', plan: 'once', status: 'pending', selected: true, pendingFrom: 'new', lastScan: null }
const active = { ...pending, status: 'active', pendingFrom: null, nextRunAt: '2026-10-28T10:00:00Z' }
const started = { ...active, nextRunAt: null, lastScan: { id: 'scan_9', status: 'queued' } }
const quick = { open: false, intervalMs: 5, timeout: 0.01 }

test('only Stripe Checkout and Sekura links are opened', () => {
  assert.ok(openableLink(CHECKOUT))
  assert.ok(openableLink('https://sekura.ai/app/payment-methods'))
  assert.equal(openableLink('https://evil.example/c/pay/cs_1'), null)
  assert.equal(openableLink('http://checkout.stripe.com/c/pay/cs_1'), null)
  assert.equal(openableLink('not a url'), null)
})

test('a link that is not Stripe or Sekura is refused and nothing is asked', async () => {
  asked.length = 0
  assert.equal(await runPay('https://evil.example/pay', { ...quick, plan: 'plan_1' }), PAY_EXIT.badLink)
  assert.equal(asked.length, 0)
})

test('the payment state follows the plan', () => {
  assert.equal(paymentState(pending, pending).kind, 'waiting')
  assert.equal(paymentState(pending, active).kind, 'paid')
  assert.deepEqual(paymentState(pending, started), { kind: 'started', scanId: 'scan_9', scanStatus: 'queued' })
  assert.equal(paymentState(pending, { ...pending, selected: false }).kind, 'cancelled')
  const rerun = { ...started, status: 'pending', pendingFrom: 'rerun', lastScan: { id: 'scan_old', status: 'done' } }
  assert.equal(paymentState(rerun, { ...rerun, status: 'active', pendingFrom: null, nextRunAt: null }).kind, 'cancelled')
  assert.equal(paymentState(rerun, { ...rerun, status: 'active', pendingFrom: null, nextRunAt: '2026-10-28T10:00:00Z' }).kind, 'paid')
  assert.equal(paymentState(rerun, { ...rerun, status: 'active', pendingFrom: null, lastScan: { id: 'scan_new', status: 'queued' } }).kind, 'started')
})

test('without a key it opens the link and says it cannot wait', async () => {
  delete process.env.SEKURA_API_KEY
  said = ''
  assert.equal(await runPay(CHECKOUT, { ...quick, plan: 'plan_1' }), PAY_EXIT.notSignedIn)
  assert.match(said, /Open this link in a browser to pay:\n {4}https:\/\/checkout\.stripe\.com/)
  assert.match(said, /cannot tell when the payment lands/)
})

test('after paying in the browser the same session shows the scan', async () => {
  process.env.SEKURA_API_KEY = KEY
  plansSeq = [[pending], [pending], [active], [started]]
  said = ''
  assert.equal(await runPay(CHECKOUT, { ...quick, timeout: 1, plan: 'plan_1' }), PAY_EXIT.started)
  assert.match(said, /Payment received\. The scan of acme\/api has started: scan id scan_9 \(queued\)/)
  assert.ok(said.includes(scanLink('scan_9')))
})

test('a monthly plan is named Weekly or More frequently once its first scan starts', async () => {
  for (const [tier, name] of [['always', 'Weekly'], ['pro', 'More frequently'], ['plus', 'Your monthly plan']]) {
    const p = { ...pending, plan: tier }
    plansSeq = [[p], [{ ...started, plan: tier }]]
    said = ''
    assert.equal(await runPay(CHECKOUT, { ...quick, timeout: 1, plan: 'plan_1' }), PAY_EXIT.started)
    assert.match(said, new RegExp(`Payment received\\. ${name} is on for acme/api, and its first scan has started`), tier)
  }
})

test('Checkout closed unpaid is reported, after two reads agree', async () => {
  plansSeq = [[pending], [{ ...pending, selected: false }], [{ ...pending, selected: false }]]
  said = ''
  assert.equal(await runPay(CHECKOUT, { ...quick, timeout: 1, plan: 'plan_1' }), PAY_EXIT.cancelled)
  assert.match(said, /closed without paying, so nothing was charged/)
})

test('no payment before the timeout says so and keeps the link valid', async () => {
  plansSeq = [[pending]]
  said = ''
  assert.equal(await runPay(CHECKOUT, { ...quick, plan: 'plan_1' }), PAY_EXIT.timeout)
  assert.match(said, /No payment yet/)
})

const visa = { brand: 'Visa', last4: '4242', masked: 'Visa •••• •••• •••• 4242', isDefault: true }
const master = { brand: 'Mastercard', last4: '5100', masked: 'Mastercard •••• •••• •••• 5100', isDefault: false }

test('billing lists the saved cards masked, never more', async () => {
  billingSeq = [{ card: { brand: 'Visa', last4: '4242' }, cards: [visa, master] }]
  said = ''
  assert.equal(await runBilling({}), 0)
  assert.match(said, /Visa •••• •••• •••• 4242 {2}\(default\)/)
  assert.match(said, /Mastercard •••• •••• •••• 5100/)
  assert.doesNotMatch(said, /\d{5,}/)
  assert.deepEqual(cardLines({ cards: [master] }), ['Mastercard •••• •••• •••• 5100'])
})

test('billing --open waits for the cards to change and shows the new list', async () => {
  billingSeq = [{ cards: [visa] }, { cards: [visa] }, { cards: [visa, master] }]
  said = ''
  assert.equal(await runBilling({ open: true, browser: false, intervalMs: 5, timeout: 1 }), 0)
  assert.match(said, /Open this link in a browser to add or change a card:\n {4}https:\/\/sekura\.ai\/app\/payment-methods/)
  assert.match(said, /Your cards now:/)
  assert.match(said, /Mastercard •••• •••• •••• 5100/)
})

test('billing --open on a server with the CLI routes opens Stripe: the portal, or card setup when there is no customer yet', async () => {
  const { billingPage } = await import('../dist/commands/billing.js')
  cliRoutes = { '/billing/portal': { status: 200, body: { ok: true, url: 'https://billing.stripe.com/p/session/test_1' } } }
  assert.deepEqual(await billingPage(KEY), { link: 'https://billing.stripe.com/p/session/test_1', what: 'portal' })
  cliRoutes = {
    '/billing/portal': { status: 404, body: { ok: false, code: 'no_customer', error: 'No Stripe customer yet.', message: 'No Stripe customer yet.' } },
    '/billing/card': { status: 200, body: { ok: true, url: 'https://checkout.stripe.com/c/pay/cs_setup_1', sessionId: 'cs_setup_1' } },
  }
  assert.deepEqual(await billingPage(KEY), { link: 'https://checkout.stripe.com/c/pay/cs_setup_1', what: 'card' })
  cliRoutes = { '/billing/portal': { status: 403, body: { ok: false, code: 'cli_sign_in_required', error: 'x', message: 'x' } } }
  assert.equal((await billingPage(KEY)).what, 'web', 'a key without the cli scope gets the Sekura page')
  cliRoutes = { '/billing/portal': { status: 200, body: { ok: true, url: 'https://evil.example/portal' } }, '/billing/card': { status: 200, body: { ok: true, url: 'https://evil.example/card' } } }
  assert.equal((await billingPage(KEY)).what, 'web', 'a link that is not Stripe or Sekura is never opened')
  cliRoutes = null
  assert.equal((await billingPage(KEY)).what, 'web', 'a server without the routes gets the Sekura page')
})

test('pay --abandon cancels a pending payment, and says so when the server cannot', async () => {
  cliRoutes = { '/payments/abandon': { status: 200, body: { ok: true, abandoned: true, status: 'abandoned', planIds: ['plan_1'] } } }
  said = ''
  assert.equal(await runPay(undefined, { abandon: true, plan: 'plan_1' }), 0)
  assert.match(said, /The payment was cancelled\. Nothing was charged/)
  cliRoutes = { '/payments/abandon': { status: 409, body: { ok: false, code: 'paid', error: 'paid', message: 'paid' } } }
  said = ''
  assert.equal(await runPay(undefined, { abandon: true, plan: 'plan_1' }), 0)
  assert.match(said, /That payment went through/)
  cliRoutes = null
  said = ''
  assert.equal(await runPay(undefined, { abandon: true, plan: 'plan_1' }), PAY_EXIT.badLink)
  assert.match(said, /This Sekura server cannot cancel a payment from here/)
  said = ''
  assert.equal(await runPay(undefined, { abandon: true }), PAY_EXIT.badLink)
  assert.match(said, /--abandon needs --plan <id>/)
})

test('billing lists the monthly plans by repository: name, plan and schedule, and no one-time scan', async () => {
  billingSeq = [{ cards: [visa] }]
  plansSeq = [[
    { id: 'p1', owner: 'Srivarsha1031', name: 'DVWA', plan: 'always', tier: 'always', status: 'active', schedule: { description: 'on demand' } },
    { id: 'p2', owner: 'acme', name: 'api', plan: 'always', tier: 'pro', status: 'active', schedule: { description: 'every Monday at 09:00' }, canceledAt: '2026-11-20T10:00:00Z', currentPeriodEnd: '2026-12-20T10:00:00Z' },
    { id: 'p3', owner: 'acme', name: 'web', plan: 'once', tier: 'once', status: 'active', schedule: null },
    { id: 'p4', owner: 'acme', name: 'new', plan: 'always', tier: 'always', status: 'pending', schedule: { description: 'on demand' } },
  ]]
  said = ''
  assert.equal(await runBilling({}), 0)
  assert.ok(said.indexOf('Visa •••• •••• •••• 4242') < said.indexOf('Monthly plans:'), 'the cards first')
  assert.match(said, /Srivarsha1031\/DVWA · Weekly · on demand/)
  assert.match(said, /acme\/api · More frequently · every Monday at 09:00 · cancelled, ends 20 December 2026/)
  // A one-time scan is not a plan (Varsha's test, P6).
  assert.doesNotMatch(said, /acme\/web|One-time scan/)
  assert.doesNotMatch(said, /acme\/new/, 'a plan waiting on a payment is not active')
  plansSeq = [[]]
  said = ''
  assert.equal(await runBilling({}), 0)
  assert.match(said, /No monthly plans\./)
})
