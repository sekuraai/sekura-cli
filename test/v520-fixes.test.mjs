// Varsha's test of 0.5.20 on dev.sekura.ai (1 December 2026), the
// command-line findings: a first-scan watch that ended before the scan did
// (bug 6), one scan under two ids (bug 7), a skill that sent a dev account to
// production's login (bug 8), schedule questions before "already on a plan"
// (bug 14), "Cancel the plan?" over a plan already cancelled and a crash on
// Yes (bug 15), a No to a cancel that said "nothing was started" (bug 16), a
// previous account's default repository (bug 17), refusals written for an
// agent, and the init, login and status wording. Also the user-agent on every
// request and the ok: false form of a refusal. Run after `npm run build`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-v520-home-'))
const BIN = mkdtempSync(join(tmpdir(), 'sekura-v520-bin-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
process.env.PATH = BIN
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_ENDPOINT
delete process.env.SEKURA_API_KEY

const { version } = createRequire(import.meta.url)('../package.json')
const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '')

let said = ''
const write = process.stderr.write.bind(process.stderr)
process.stderr.write = (s, ...rest) => { said += String(s); return write(s, ...rest) }
const out = process.stdout.write.bind(process.stdout)
const quietly = async (fn) => {
  process.stdout.write = () => true
  try { return await fn() } finally { process.stdout.write = out }
}

const KEY = 'sek_live_V520TestKey0123456789abcdWXYZ'
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const ok = (data, text = data.text ?? '') => json(200, { jsonrpc: '2.0', id: 1, result: { content: [{ type: 'text', text }], structuredContent: data } })
const refused = (data, text) => json(200, { jsonrpc: '2.0', id: 1, result: { isError: true, content: [{ type: 'text', text }], structuredContent: { ok: false, ...data } } })

let seen = []
/** Answers by tool name (a tools/call) or by path (the CLI routes). */
const serve = (routes) => {
  seen = []
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body && typeof init.body === 'string' && init.body.startsWith('{') ? JSON.parse(init.body) : null
    const name = body?.params?.name ?? new URL(String(url)).pathname
    seen.push({ url: String(url), name, args: body?.params?.arguments, headers: init.headers })
    const r = routes[name]
    if (!r) return json(404, { error: 'not_found' })
    return typeof r === 'function' ? r(body?.params?.arguments ?? {}) : r.clone()
  }
}
const called = (name) => seen.filter((s) => s.name === name)

const { call, cliApi, ToolError, bareScanId } = await import('../dist/api.js')
const { USER_AGENT } = await import('../dist/errors.js')
const { Exit, EXIT } = await import('../dist/exit.js')
const { confirmQuote, SCAN_WATCH_MS } = await import('../dist/flow.js')
const { refusalText, ready, stoppedWatching } = await import('../dist/commands/shared.js')
const { withEndpoint, setCommandOrigin } = await import('../dist/ui.js')
const { skillTextFor } = await import('../dist/skill.js')
const { runScanShow, runScanCancel } = await import('../dist/commands/scan.js')
const { runPlanStart, runPlanCancel } = await import('../dist/commands/plans.js')
const { runLogin, runLogout } = await import('../dist/commands/login.js')
const { readiness } = await import('../dist/steps.js')
const { saveKey } = await import('../dist/auth.js')
const { defaultRepository, setDefaultRepository } = await import('../dist/state.js')
const { runInit } = await import('../dist/commands/init.js')

const exits = (pattern) => (e) => e instanceof Exit && pattern.test(e.message)

test('every request to Sekura says it comes from this CLI, by version', async () => {
  assert.equal(USER_AGENT, `sekura-cli/${version}`)
  serve({ getAccount: ok({ email: 'a@example.test' }), '/api/cli/v1/terms': json(200, {}) })
  await call(KEY, 'getAccount')
  await cliApi(KEY, 'GET', '/terms')
  assert.equal(seen.length, 2)
  for (const s of seen) assert.equal(s.headers['user-agent'], USER_AGENT, s.name)
})

test('a refusal with ok: false and a code is a refusal, with or without isError', async () => {
  serve({ quoteScan: ok({ ok: false, code: 'once_not_sold', repository: 'o/r', link: 'https://sekura.ai/app' }, 'Sekura sells one-time scans only as the first scan. https://sekura.ai/app') })
  const e = await call(KEY, 'quoteScan', { repository: 'o/r' }).then(() => null, (x) => x)
  assert.ok(e instanceof ToolError, 'not read as a quote')
  assert.equal(e.code, 'once_not_sold')
  assert.equal(e.data.repository, 'o/r')
  assert.equal(e.message, 'Sekura sells one-time scans only as the first scan.')
  serve({ getAccount: ok({ ok: true, email: 'a@example.test' }) })
  assert.equal((await call(KEY, 'getAccount')).data.email, 'a@example.test', 'an answer that is ok stays an answer')
})

test('bug 6: a scan is watched for at least 90 minutes, and a watch that stops names the command that saves the report', async () => {
  assert.ok(SCAN_WATCH_MS >= 90 * 60_000)
  assert.match(stoppedWatching('skipped', 'ss-179b'), /^Stopped watching; the scan carries on\. When it finishes, this saves the report: npx sekura@latest report 179b$/)
  setCommandOrigin('https://dev.sekura.ai')
  try { assert.match(withEndpoint(stoppedWatching('timeout', '179b')), /npx sekura@latest --endpoint https:\/\/dev\.sekura\.ai report 179b/) } finally { setCommandOrigin(null) }
  process.env.SEKURA_API_KEY = KEY
  try {
    serve({ getScan: ok({ scan: { id: 'ss-179b', status: 'running', target_owner: 'o', target_repo: 'r' }, link: 'https://sekura.ai/app/scans/ss-179b' }) })
    await assert.rejects(runScanShow('179b', { watch: true, timeoutMs: 30, intervalMs: 10 }), (e) => e instanceof Exit && e.code === EXIT.stoppedWaiting && /npx sekura@latest report 179b/.test(e.message))
  } finally { delete process.env.SEKURA_API_KEY }
})

test('bug 7: a scan id is accepted in both forms and shown in one', async () => {
  assert.equal(bareScanId('ss-179b11a5-aa'), '179b11a5-aa')
  assert.equal(bareScanId(' 179b11a5-aa '), '179b11a5-aa')
  process.env.SEKURA_API_KEY = KEY
  try {
    serve({
      getScan: ok({ scan: { id: 'ss-179b', status: 'done', target_owner: 'o', target_repo: 'r', findings_count: 0 }, link: 'https://sekura.ai/app/scans/ss-179b' }),
      getScanFindings: ok({ scanId: 'ss-179b', total: 0, counts: {}, findings: [] }),
    })
    said = ''
    await runScanShow('ss-179b')
    assert.equal(called('getScan')[0].args.scanId, '179b', 'the bare form is sent')
    assert.match(plain(said), /Scan 179b of o\/r: done/)
    assert.match(plain(said), /npx sekura@latest report 179b\b/)
    assert.doesNotMatch(plain(said).replace(/https:\S+/g, ''), /ss-179b/, 'the ss- form appears only inside the dashboard link')
  } finally { delete process.env.SEKURA_API_KEY }
})

test('bug 8: the skill installed for another server carries it in every command', () => {
  const prod = skillTextFor('https://sekura.ai/mcp')
  assert.doesNotMatch(prod, /npx sekura@latest --endpoint/)
  const dev = skillTextFor('https://dev.sekura.ai/mcp')
  assert.ok(dev.match(/npx sekura@latest/g).length > 5)
  assert.doesNotMatch(dev, /npx sekura@latest(?! --endpoint https:\/\/dev\.sekura\.ai\b)/, 'every command names the server')
  assert.ok(dev.includes('`npx sekura@latest --endpoint https://dev.sekura.ai login`'))
  assert.ok(!dev.includes('https://sekura.ai/mcp'), 'the server address is this one')
  assert.match(dev, /give the full command for the server this tool points at/)
})

test('bug 14: plan start on a repository already on a plan says so before asking anything', async () => {
  process.env.SEKURA_API_KEY = KEY
  try {
    serve({ getPlans: ok({ plans: [{ id: 'p1', owner: 'Srivarsha1031', name: 'NodeGoat', plan: 'always', tier: 'always', status: 'active', schedule: { description: 'every Monday at 09:00' } }] }) })
    said = ''
    // No schedule flags and no terminal: before the fix this asked for a
    // schedule (or refused for want of one) before it looked.
    await assert.rejects(runPlanStart('srivarsha1031/nodegoat', {}), exits(/is already on Weekly, scanned every Monday at 09:00\. Nothing was started or charged\.\n {2}To change when it runs: npx sekura@latest plan schedule srivarsha1031\/nodegoat\. To end it: npx sekura@latest plan cancel srivarsha1031\/nodegoat/))
    assert.equal(called('quoteAlways').length, 0)
    serve({ getPlans: ok({ plans: [{ id: 'p1', owner: 'o', name: 'r', plan: 'always', status: 'active', canceledAt: '2026-11-30T00:00:00Z' }] }) })
    await assert.rejects(runPlanStart('o/r', {}), exits(/needs a schedule/), 'a cancelled plan can be started again')
  } finally { delete process.env.SEKURA_API_KEY }
})

const ALREADY = { text: 'The monthly plan for o/r was already cancelled on 30 November 2026. Its scheduled scans continue until 30 December 2026, and then stop. Nothing was changed.', alreadyCancelled: true, planId: 'p1', repository: 'o/r' }

test('bug 15: an answer with no confirm step is shown, and nothing is asked or confirmed', async () => {
  said = ''
  const r = await confirmQuote({ op: 'previewCancelPlan', args: {}, fetch: async () => ({ text: ALREADY.text, data: ALREADY }) })
  assert.equal(r.kind, 'answered')
  assert.match(said, /already cancelled/)
  process.env.SEKURA_API_KEY = KEY
  try {
    serve({ previewCancelPlan: ok(ALREADY) })
    said = ''
    await runPlanCancel('o/r', {})
    assert.match(plain(said), /already cancelled/)
    assert.doesNotMatch(plain(said), /Cancel the plan|no terminal/)
    assert.equal(called('cancelPlan').length, 0)
    serve({ previewCancelScan: ok({ text: 'Scan 1 was already cancelled. Nothing was changed.', alreadyCancelled: true }) })
    await runScanCancel('ss-1', {})
    assert.equal(called('previewCancelScan')[0].args.scanId, '1')
    assert.equal(called('cancelScan').length, 0)
  } finally { delete process.env.SEKURA_API_KEY }
})

test('bug 16: a cancel says "Nothing was cancelled.", not "Nothing was started or charged."', async () => {
  process.env.SEKURA_API_KEY = KEY
  try {
    serve({ previewCancelScan: ok({ text: 'Cancelling stops the scan.', needsConfirmation: true, confirmOperation: 'cancelScan', confirmArguments: { scanId: '1', confirm: true } }) })
    said = ''
    await quietly(() => runScanCancel('1', { quote: true }))
    assert.match(plain(said), /Nothing was cancelled\./)
    assert.doesNotMatch(plain(said), /Nothing was started or charged/)
  } finally { delete process.env.SEKURA_API_KEY }
})

test('bug 17: logout forgets the default repository, and status names one only if the account can scan it', async () => {
  saveKey(KEY, 'varsha@example.test', 'legacy')
  setDefaultRepository('Srivarsha1031/NodeGoat')
  serve({ '/.well-known/oauth-authorization-server': json(404, {}) })
  said = ''
  await runLogout()
  assert.equal(defaultRepository(), null)
  assert.match(plain(said), /Forgot your default repository, Srivarsha1031\/NodeGoat/)

  setDefaultRepository('Srivarsha1031/NodeGoat')
  const account = ok({ email: 'other@example.test', termsAccepted: true, emailVerified: true })
  const repos = (names) => ok({ installations: [{ account: 'other', repositories: names.map((fullName) => ({ fullName })) }] })
  serve({ getAccount: account, listRepositories: repos(['other/app']), getPlans: ok({ plans: [] }), getBilling: ok({ cards: [] }) })
  let r = await readiness(KEY, { cwd: HOME })
  assert.equal(r.defaultRepository, null)
  assert.doesNotMatch(r.checks.find((c) => c.id === 'repositories').detail, /default/)
  serve({ getAccount: account, listRepositories: repos(['other/app', 'srivarsha1031/nodegoat']), getPlans: ok({ plans: [] }), getBilling: ok({ cards: [] }) })
  r = await readiness(KEY, { cwd: HOME })
  assert.equal(r.defaultRepository, 'srivarsha1031/nodegoat')
  setDefaultRepository(null)
})

test('refusals are written to the person, with the terminal commands for their code', () => {
  const e = (code, message, data = {}) => new ToolError({ op: 'x', code, message, data, link: 'https://sekura.ai/app' })
  const once = refusalText(e('once_not_sold', 'Sekura sells one-time scans only as the first scan. Nothing was started or charged.', { repository: 'o/r' }))
  assert.match(once, /\n {2}Put it on a plan: npx sekura@latest plan start o\/r$/)
  // The server's older words, for an agent: no tool name reaches the terminal.
  const always = refusalText(e('already_always', 'o/r is already on a monthly plan on this account. updateSchedule changes when it runs; cancelPlan ends it. Nothing was started or charged.', { planId: 'p1' }), 'o/r')
  assert.match(always, /^o\/r is already on a monthly plan on this account\. Nothing was started or charged\./)
  assert.doesNotMatch(always, /updateSchedule|cancelPlan|quoteAlways|the person|connector/)
  assert.match(always, /To change when it runs: npx sekura@latest plan schedule o\/r\. To end it: npx sekura@latest plan cancel o\/r/)
  const pending = refusalText(e('pending', 'o/r is already waiting on a payment. If the person still has that payment link, paying there finishes it. Nothing new was started or charged.', { planId: 'p9', repository: 'o/r', checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_test_1' }))
  assert.doesNotMatch(pending, /the person/)
  assert.match(pending, /To pay: open https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_1/)
  assert.match(pending, /To wait for it: npx sekura@latest pay --plan p9/)
  assert.match(pending, /To cancel it: npx sekura@latest pay --plan p9 --abandon/)
  const noLink = refusalText(e('pending', 'Waiting on a payment.', { planId: 'p9', checkoutUrl: 'https://evil.example/pay' }))
  assert.doesNotMatch(noLink, /evil/, 'only a Stripe or Sekura link is given to open')
  setCommandOrigin('https://dev.sekura.ai')
  try { assert.match(withEndpoint(once), /npx sekura@latest --endpoint https:\/\/dev\.sekura\.ai plan start o\/r/) } finally { setCommandOrigin(null) }
  const twice = refusalText(e('once_not_sold', 'To scan o/r, put it on a monthly plan: Weekly. Run npx sekura@latest plan start o/r', { repository: 'o/r' }))
  assert.equal(twice.match(/plan start o\/r/g).length, 1, 'a command the words already carry is not said twice')
  const older = refusalText(e('once_not_sold', 'To scan o/r, put it on a monthly plan: Weekly ($10 a month). Call quoteAlways with the repository and a schedule. Nothing was started or charged.', { repository: 'o/r' }))
  assert.match(older, /^To scan o\/r, put it on a monthly plan: Weekly \(\$10 a month\)\. Nothing was started or charged\. https:\/\/sekura\.ai\/app\n {2}Put it on a plan: npx sekura@latest plan start o\/r$/)
})

test('a refusal inside a command becomes the person\'s words and commands, with the command\'s own repository', async () => {
  await assert.rejects(
    ready(async () => { throw new ToolError({ op: 'quoteAlways', code: 'already_always', message: 'It is already on a monthly plan. Nothing was started or charged.' }) }, { repository: 'o/r' }),
    (x) => x instanceof Exit && x.code === EXIT.error && /plan cancel o\/r/.test(x.message) && x.data.code === 'already_always',
  )
})

test('login while signed in says so, and how to use another account', async () => {
  saveKey(KEY, 'varsha@example.test', 'legacy')
  serve({ getAccount: ok({ email: 'varsha@example.test', termsAccepted: true }) })
  said = ''
  await runLogin({ cwd: HOME })
  assert.match(plain(said), /Already signed in as varsha@example\.test\. To use another account, run npx sekura@latest logout first\./)
})

test('init: step 1 names the connected tools and counts the rest; the menu says "Let me choose"', async () => {
  mkdirSync(join(HOME, '.cursor'), { recursive: true })
  const { ENDPOINT } = await import('../dist/catalogue.js')
  writeFileSync(join(HOME, '.cursor', 'mcp.json'), JSON.stringify({ mcpServers: { sekura: { url: ENDPOINT } } }))
  mkdirSync(join(HOME, '.kiro'), { recursive: true })
  said = ''
  await runInit({ cwd: HOME, verify: false, login: false })
  const text = plain(said).split('1. Detect tools')[1].split(/\n {2}2\. /)[0]
  assert.match(text, /✓ Cursor {2}connected/)
  assert.match(text, /⚠ \d+ other tools? found; you choose (?:them|it) in the next step\./)
  assert.doesNotMatch(text, /needs setup/)
  assert.doesNotMatch(text, /Kiro/, 'a tool not connected is counted, not named, in step 1')
  const { readFileSync } = await import('node:fs')
  const init = readFileSync(new URL('../dist/commands/init.js', import.meta.url), 'utf8')
  assert.ok(init.includes("'Let me choose'"))
  assert.ok(init.includes('Give your coding tools this sign-in? (No: each tool signs in on its own'))
  assert.ok(!init.includes('Use your saved sign-in?'))
})
