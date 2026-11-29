import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-flow-home-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_ENDPOINT
delete process.env.SEKURA_API_KEY

let said = ''
const write = process.stderr.write.bind(process.stderr)
process.stderr.write = (s, ...rest) => { said += String(s); return write(s, ...rest) }
let printed = ''
const out = process.stdout.write.bind(process.stdout)
const capture = async (fn) => {
  printed = ''
  process.stdout.write = (s) => { printed += String(s); return true }
  try { return await fn() } finally { process.stdout.write = out }
}

const { confirmQuote, needsAgreement, maxPriceCents, amountOf, requireKey, exitCodeOfStart, scanFinished } = await import('../dist/flow.js')
const { EXIT, Exit } = await import('../dist/exit.js')
const { findQuote, statePath } = await import('../dist/state.js')
const { ENDPOINT } = await import('../dist/catalogue.js')

const DISCLOSURE = { version: 'v3', text: 'I authorize Sekura to test acme/api.' }
const paid = {
  text: 'A one-time scan of acme/api.\nI authorize Sekura to test acme/api.\nPrice: $10.',
  price: '$10', amountCents: 1000, needsConfirmation: true, disclosure: DISCLOSURE,
  confirmOperation: 'startScan', confirmArguments: { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 },
  paymentOptions: [
    { method: 'saved_card', label: 'Visa', masked: 'Visa •••• •••• •••• 4242', card: 'pm_visa', last4: '4242', isDefault: true, payment: { savedCard: { card: 'pm_visa' } } },
    { method: 'checkout', label: 'Pay with a Checkout link' },
  ],
}
const free = { ...paid, text: 'Price: nothing.', price: 'free', amountCents: 0, freeFirstScan: true, confirmArguments: { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 0 }, paymentOptions: [] }
const plain = { text: 'Cancelling stops the scan.', needsConfirmation: true, confirmOperation: 'cancelScan', confirmArguments: { scanId: 'ss-1' } }

let fetched = 0
const request = (quote, flags) => ({
  op: 'quoteScan', args: { repository: 'acme/api' }, flags, command: 'npx sekura@latest scan acme/api',
  fetch: async () => { fetched++; return { text: quote.text, data: quote } },
})
const exits = (code, pattern) => (e) => e instanceof Exit && e.code === code && (!pattern || pattern.test(e.message))

test('a quote needs agreement when it carries authorization wording or a price, and --max-price is read in dollars', () => {
  assert.equal(needsAgreement(paid), true)
  assert.equal(needsAgreement(free), true, 'a free scan is still authorized')
  assert.equal(needsAgreement(plain), false)
  assert.equal(amountOf(paid), 1000)
  assert.equal(amountOf({}), null)
  assert.equal(maxPriceCents('10'), 1000)
  assert.equal(maxPriceCents('$9.99'), 999)
  assert.equal(maxPriceCents(0), 0)
  assert.equal(maxPriceCents(undefined), null)
  assert.throws(() => maxPriceCents('ten'), exits(EXIT.error, /--max-price takes an amount in US dollars/))
})

test('--yes alone never starts anything paid or authorized: exit 6, after the quote is shown', async () => {
  said = ''
  await assert.rejects(confirmQuote(request(paid, { yes: true })), exits(EXIT.agreementRequired, /--yes alone does not start anything paid or authorized/))
  assert.match(said, /I authorize Sekura to test acme\/api\./)
  await assert.rejects(confirmQuote(request(free, { yes: true })), exits(EXIT.agreementRequired))
})

test('--yes with --max-price agrees at or under the price, and declines above it', async () => {
  await assert.rejects(confirmQuote(request(paid, { yes: true, maxPrice: '5' })), exits(EXIT.declined, /above --max-price \$5/))
  const agreed = await confirmQuote(request(paid, { yes: true, maxPrice: '10' }))
  assert.equal(agreed.kind, 'agreed')
  assert.equal(agreed.how, 'yes-flag')
  assert.equal(agreed.confirmOperation, 'startScan')
  assert.deepEqual(agreed.confirmArguments, { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 }, 'no card is charged unless one is named')
  const carded = await confirmQuote(request(paid, { yes: true, maxPrice: '10', card: '4242' }))
  assert.deepEqual(carded.confirmArguments.payment, { savedCard: { card: 'pm_visa' } })
  await assert.rejects(confirmQuote(request(paid, { yes: true, maxPrice: '10', card: '0000' })), exits(EXIT.error, /not one of the saved cards/))
  const zero = await confirmQuote(request(free, { yes: true, maxPrice: '0' }))
  assert.equal(zero.confirmArguments.amountCents, 0, 'the free first scan is accepted with --max-price 0')
})

test('--yes is enough for something that is neither paid nor authorized', async () => {
  const agreed = await confirmQuote({ ...request(plain, { yes: true }), op: 'previewCancelScan' })
  assert.equal(agreed.kind, 'agreed')
  assert.deepEqual(agreed.confirmArguments, { scanId: 'ss-1' })
})

test('without a terminal and without a flag nothing is agreed: exit 6', async () => {
  await assert.rejects(confirmQuote(request(paid, {})), exits(EXIT.agreementRequired, /no terminal to agree in/))
})

test('--quote saves the quote and starts nothing; --confirm starts exactly that one without asking Sekura again', async () => {
  said = ''
  const quoted = await confirmQuote(request(paid, { quote: true }))
  assert.equal(quoted.kind, 'quoted')
  const id = quoted.cached.quoteId
  assert.match(id, /^q_[A-Za-z0-9_-]+$/)
  assert.ok(said.includes(`--confirm ${id}`), said)
  assert.match(said, /Nothing was started or charged\./)
  assert.equal(findQuote(id).status, 'found')
  fetched = 0
  const agreed = await confirmQuote(request(paid, { confirm: id }))
  assert.equal(fetched, 0)
  assert.equal(agreed.how, 'confirm-flag')
  assert.equal(agreed.quoteId, id)
  assert.deepEqual(agreed.confirmArguments, { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 })
  await assert.rejects(confirmQuote(request(paid, { confirm: id, maxPrice: '5' })), exits(EXIT.declined, /above --max-price/))
})

test('--quote --json prints the quote as data on stdout and nothing else there', async () => {
  const quoted = await capture(() => confirmQuote(request(paid, { quote: true, json: true, card: 'default' })))
  const data = JSON.parse(printed)
  assert.equal(data.quoteId, quoted.cached.quoteId)
  assert.equal(data.confirmOperation, 'startScan')
  assert.equal(data.amountCents, 1000)
  assert.deepEqual(data.confirmArguments.payment, { savedCard: { card: 'pm_visa' } })
  assert.match(data.text, /I authorize Sekura/)
})

test('--confirm refuses a quote that is unknown, expired, or for another operation', async () => {
  await assert.rejects(confirmQuote(request(paid, { confirm: 'q_nope' })), exits(EXIT.error, /There is no quote q_nope saved here/))
  const file = JSON.parse(readFileSync(statePath(), 'utf8'))
  file.servers[ENDPOINT].quotes.q_old = { quoteId: 'q_old', op: 'quoteScan', args: {}, confirmOperation: 'startScan', confirmArguments: {}, amountCents: 1000, price: '$10', text: 'x', savedAt: '2026-11-28T10:00:00.000Z', expiresAt: '2026-11-28T10:15:00.000Z' }
  writeFileSync(statePath(), JSON.stringify(file))
  await assert.rejects(confirmQuote(request(paid, { confirm: 'q_old' })), exits(EXIT.error, /expired at 2026-11-28T10:15:00\.000Z.*Nothing was started/))
  const other = await confirmQuote({ ...request(paid, { quote: true }), op: 'quoteAlways' })
  await assert.rejects(confirmQuote(request(paid, { confirm: other.cached.quoteId })), exits(EXIT.error, /is for quoteAlways, not quoteScan/))
})

test('a command without a key exits 4; an unpaid Checkout is 3, one still waiting is 2', () => {
  assert.throws(() => requireKey(), exits(EXIT.notSignedIn, /npx sekura@latest login/))
  assert.equal(exitCodeOfStart({ kind: 'started', text: '', data: {}, scanId: 'ss-1', planId: null }), 0)
  assert.equal(exitCodeOfStart({ kind: 'payment-cancelled', plan: undefined, planId: 'plan_1', checkoutUrl: 'x' }), 3)
  assert.equal(exitCodeOfStart({ kind: 'payment-pending', why: 'timeout', planId: 'plan_1', checkoutUrl: 'x' }), 2)
  for (const s of ['done', 'failed', 'cancelled', 'expired']) assert.equal(scanFinished(s), true, s)
  assert.equal(scanFinished('running'), false)
  assert.equal(scanFinished(undefined), false)
})

test.after(() => { rmSync(HOME, { recursive: true, force: true }) })
