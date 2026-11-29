import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-api-home-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_ENDPOINT
delete process.env.SEKURA_API_KEY

const { call, callTool, cliApi, isMissingRoute, isToolError, listRepositories, paymentRequiredOf, tools, SignedOut, ToolError, CLI_API } = await import('../dist/api.js')
const { exitCodeFor } = await import('../dist/exit.js')

const KEY = 'sek_live_ApiTestKey0123456789abcdWXYZ'
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const rpc = (result) => json(200, { jsonrpc: '2.0', id: 1, result })
const seen = []
const answer = (fn) => { seen.length = 0; globalThis.fetch = async (url, init = {}) => { seen.push({ url: String(url), method: init.method, auth: init.headers?.authorization, body: init.body ? JSON.parse(init.body) : null }); return fn(String(url), init) } }
const refusal = async (p) => { try { await p } catch (e) { return e } throw new Error('it was not refused') }

test('a tool answer comes back as its prose and its data', async () => {
  answer(() => rpc({ content: [{ type: 'text', text: 'Three repositories.' }], structuredContent: { installations: [] } }))
  assert.deepEqual(await call(KEY, 'listRepositories'), { text: 'Three repositories.', data: { installations: [] } })
  assert.equal(seen[0].url, 'https://sekura.ai/mcp')
  assert.equal(seen[0].auth, `Bearer ${KEY}`)
  assert.deepEqual(seen[0].body.params, { name: 'listRepositories', arguments: {} })
  answer(() => rpc({ content: [{ type: 'text', text: 'short' }], structuredContent: { text: 'The quote, in full.', confirmOperation: 'startScan' } }))
  assert.equal((await tools.quoteScan(KEY, { repository: 'acme/api' })).text, 'The quote, in full.', 'a quote carries its own prose')
  assert.deepEqual(seen[0].body.params, { name: 'quoteScan', arguments: { repository: 'acme/api' } })
})

test('payment_required keeps its Checkout link and plan id', async () => {
  const data = { ok: false, code: 'payment_required', link: 'https://sekura.ai/app', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1', planId: 'plan_7', amount: 1000, currency: 'usd', repository: 'acme/api', authorizationRecorded: true }
  answer(() => rpc({ isError: true, content: [{ type: 'text', text: 'Payment is needed before the scan starts. https://sekura.ai/app' }], structuredContent: data }))
  const e = await refusal(tools.startScan(KEY, { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 }))
  assert.ok(e instanceof ToolError)
  assert.equal(e.op, 'startScan')
  assert.equal(e.code, 'payment_required')
  assert.equal(e.message, 'Payment is needed before the scan starts.', 'the link is carried beside the sentence, not inside it')
  assert.equal(e.link, 'https://sekura.ai/app')
  assert.equal(e.data.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_1')
  assert.equal(e.data.planId, 'plan_7')
  const pay = paymentRequiredOf(e)
  assert.equal(pay.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_1')
  assert.equal(pay.planId, 'plan_7')
  assert.equal(exitCodeFor(e), 7)
  assert.equal(paymentRequiredOf(new ToolError({ op: 'startScan', code: 'payment_required', message: 'x' })), null, 'without a link there is nothing to open')
  assert.equal(paymentRequiredOf(new Error('x')), null)
})

test('a refusal carries its code and data; an older answer with the data in a text block is read too', async () => {
  answer(() => rpc({ isError: true, content: [{ type: 'text', text: 'The Terms are not accepted.' }], structuredContent: { ok: false, code: 'consent_required' } }))
  const consent = await refusal(call(KEY, 'quoteScan', { repository: 'acme/api' }))
  assert.ok(isToolError(consent, 'consent_required'))
  assert.equal(isToolError(consent, 'not_granted'), false)
  assert.equal(exitCodeFor(consent), 5)
  answer(() => rpc({ isError: true, content: [{ type: 'text', text: 'Refused.' }, { type: 'text', text: '{"code":"not_granted","repository":"acme/api"}' }] }))
  const old = await refusal(call(KEY, 'quoteScan', {}))
  assert.equal(old.code, 'not_granted')
  assert.equal(old.data.repository, 'acme/api')
  answer(() => rpc({ isError: true, content: [] }))
  const bare = await refusal(call(KEY, 'quoteScan', {}))
  assert.equal(bare.code, 'refused')
  assert.equal(bare.message, 'Sekura refused quoteScan')
})

test('a 401 is signed out, a 403 keeps the server\'s code, a 5xx is a plain sentence', async () => {
  answer(() => json(401, { error: 'invalid_token', error_description: 'revoked' }))
  await assert.rejects(callTool(KEY, 'getAccount'), (e) => e instanceof SignedOut && e.message === 'revoked')
  answer(() => json(403, { error: 'insufficient_scope', error_description: 'This key cannot write.' }))
  const scope = await refusal(call(KEY, 'startScan', {}))
  assert.equal(scope.code, 'insufficient_scope')
  assert.equal(scope.status, 403)
  answer(() => json(502, {}))
  await assert.rejects(call(KEY, 'getAccount'), /had a problem answering \(HTTP 502\)/)
})

test('the CLI router: a bare 404 is an old server, a 404 with a code is an answer', async () => {
  answer(() => json(404, { ok: false }))
  const missing = await refusal(cliApi(KEY, 'GET', '/terms'))
  assert.equal(seen[0].url, `https://sekura.ai${CLI_API}/terms`)
  assert.equal(seen[0].method, 'GET')
  assert.equal(seen[0].auth, `Bearer ${KEY}`)
  assert.equal(isMissingRoute(missing), true)
  answer(() => new Response('Not Found', { status: 404 }))
  assert.equal(isMissingRoute(await refusal(cliApi(KEY, 'POST', '/keys', { name: 'x' }))), true)
  answer(() => json(404, { ok: false, code: 'no_customer', error: 'No Stripe customer yet.', message: 'No Stripe customer yet.' }))
  const customer = await refusal(cliApi(KEY, 'POST', '/billing/portal'))
  assert.equal(isMissingRoute(customer), false)
  assert.ok(isToolError(customer, 'no_customer'))
  assert.equal(customer.message, 'No Stripe customer yet.')
  assert.equal(customer.status, 404)
  answer(() => json(403, { ok: false, code: 'cli_sign_in_required', error: 'Sign in with the Sekura CLI.', message: 'Sign in with the Sekura CLI.' }))
  assert.ok(isToolError(await refusal(cliApi(KEY, 'GET', '/terms')), 'cli_sign_in_required'))
  answer(() => json(409, { ok: false, code: 'terms_changed', error: 'The Terms changed.', message: 'The Terms changed.', terms: { version: '4' } }))
  const changed = await refusal(cliApi(KEY, 'POST', '/terms', { version: '3', textHash: 'abc', accept: true, marketing: false }))
  assert.equal(changed.code, 'terms_changed')
  assert.deepEqual(changed.data.terms, { version: '4' })
  assert.deepEqual(seen[0].body, { version: '3', textHash: 'abc', accept: true, marketing: false })
  answer(() => json(401, { ok: false, code: 'invalid_token' }))
  await assert.rejects(cliApi(KEY, 'GET', '/terms'), SignedOut)
  answer(() => json(200, { ok: true, key: 'sek_live_ToolKey', name: 'x', scopes: ['read', 'write'] }))
  assert.equal((await cliApi(KEY, 'POST', '/keys', { name: 'x' })).key, 'sek_live_ToolKey')
})

test('listRepositories asks for a refresh, and asks again without it on a server that does not take the argument', async () => {
  answer(() => rpc({ structuredContent: { installations: [], installUrl: 'https://github.com/apps/sekura/installations/new' } }))
  assert.equal((await listRepositories(KEY, { refresh: true })).installUrl, 'https://github.com/apps/sekura/installations/new')
  assert.deepEqual(seen[0].body.params.arguments, { refresh: true })
  let n = 0
  answer(() => (++n === 1
    ? rpc({ isError: true, content: [{ type: 'text', text: 'Unknown argument refresh.' }], structuredContent: { ok: false, code: 'invalid_input' } })
    : rpc({ structuredContent: { installations: [] } })))
  assert.deepEqual(await listRepositories(KEY, { refresh: true }), { installations: [] })
  assert.equal(seen.length, 2)
  assert.deepEqual(seen[1].body.params.arguments, {})
})

test.after(() => { rmSync(HOME, { recursive: true, force: true }) })
