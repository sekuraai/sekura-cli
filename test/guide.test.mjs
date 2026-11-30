// The account steps, the one question, the placeholder plan and the next
// step per tool, against a stubbed Sekura and a throwaway home. Waits run
// in milliseconds. Run after `npm run build`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-home-'))
const PROJECT = mkdtempSync(join(tmpdir(), 'sekura-project-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
process.env.PATH = mkdtempSync(join(tmpdir(), 'sekura-empty-path-'))
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_API_KEY

const { TOOLS, PENDING_KEY, nextStep, NEXT, toolById } = await import('../dist/catalogue.js')
const { buildPlan, describeStep, applyStep } = await import('../dist/plan.js')
const { waitFor } = await import('../dist/ui.js')
const { ensureRepository, ensureTerms, readiness } = await import('../dist/steps.js')
const { defaultRepository, setDefaultRepository } = await import('../dist/state.js')
const { Exit, EXIT } = await import('../dist/exit.js')
const { runInit, summary } = await import('../dist/commands/init.js')

const FAST = { intervalMs: 5, timeoutMs: 400, skipOnEnter: false }
const KEY = 'sek_live_GuideKey0123456789WXYZ'

/** Sekura, answering each tool from a queue (the last answer repeats). */
function sekura(answers) {
  const calls = []
  globalThis.fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null
    const name = body?.params?.name
    calls.push({ url: String(url), name })
    const q = answers[name]
    if (!q) throw new Error(`unexpected ${url} ${name}`)
    const data = q.length > 1 ? q.shift() : q[0]
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { structuredContent: data } }), { status: 200 })
  }
  return calls
}

test('waitFor asks until yes, and gives up at the timeout', async () => {
  let n = 0
  assert.equal(await waitFor('x', async () => ++n === 3, FAST), 'done')
  assert.equal(n, 3)
  assert.equal(await waitFor('x', async () => false, { ...FAST, timeoutMs: 30 }), 'timeout')
  let m = 0
  assert.equal(await waitFor('x', async () => { if (++m < 2) throw new Error('blip'); return true }, FAST), 'done', 'a failed ask is asked again')
})

const cliSession = (account = null) => ({ key: KEY, account, kind: 'cli', fresh: false })
const none = { installations: [], installUrl: 'https://github.com/apps/sekura/installations/new?state=signed' }
const one = { installations: [{ account: 'acme', repositories: [{ fullName: 'acme/web' }] }] }
const two = { installations: [{ account: 'acme', repositories: [{ fullName: 'acme/web' }, { fullName: 'acme/API' }, { fullName: 'acme/empty', empty: true }] }] }

test('without a terminal the repository step takes the only one, saves it as the default, and never guesses between several', async () => {
  setDefaultRepository(null)
  sekura({ getAccount: [{ termsAccepted: true }], listRepositories: [one] })
  assert.equal(await ensureRepository(cliSession(), { interactive: false, soft: true, cwd: PROJECT }), 'acme/web')
  assert.equal(defaultRepository(), 'acme/web')
  sekura({ getAccount: [{ termsAccepted: true }], listRepositories: [two] })
  assert.equal(await ensureRepository(cliSession(), { interactive: false, soft: true, cwd: PROJECT }), 'acme/web', 'the saved default')
  assert.equal(await ensureRepository(cliSession(), { interactive: false, soft: true, cwd: PROJECT, repo: 'acme/api' }), 'acme/API', 'named, matched without regard to case')
  setDefaultRepository(null)
  assert.equal(await ensureRepository(cliSession(), { interactive: false, soft: true, cwd: PROJECT, save: false }), null, 'two to choose from and nothing to choose by')
  assert.equal(defaultRepository(), null)
  await assert.rejects(ensureRepository(cliSession(), { interactive: false, cwd: PROJECT, repo: 'acme/empty' }), (e) => e instanceof Exit && e.code === EXIT.accountNotReady && /empty/.test(e.message))
})

test('with no installation the repository step gives the github.com install link, and stops with exit 5 unless told to carry on', async () => {
  let said = ''
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = (t, ...rest) => { said += String(t); return write(t, ...rest) }
  sekura({ getAccount: [{ termsAccepted: true }], listRepositories: [none] })
  assert.equal(await ensureRepository(cliSession(), { interactive: false, soft: true, cwd: PROJECT }), null)
  process.stderr.write = write
  // The link on a line of its own, never broken (Varsha's test, F8).
  assert.match(said, /Install it and choose repositories at:\n {4}https:\/\/github\.com\/apps\/sekura\/installations\/new\?state=signed\n/)
  await assert.rejects(ensureRepository(cliSession(), { interactive: false, cwd: PROJECT }), (e) => e instanceof Exit && e.code === EXIT.accountNotReady)
})

test('accepted Terms need no step; unaccepted Terms without a terminal are exit 6, or one line when told to carry on', async () => {
  globalThis.fetch = async () => { throw new Error('accepted Terms ask Sekura nothing') }
  assert.equal(await ensureTerms(cliSession({ termsAccepted: true }), { interactive: false }), 'current')
  globalThis.fetch = async (url) => {
    assert.ok(String(url).endsWith('/api/cli/v1/terms'), String(url))
    return new Response(JSON.stringify({ ok: true, state: 'none', version: '3', text: 'I agree to the Sekura Terms of Service.', textHash: 'abc', marketingText: 'Send me product news.', documents: [] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  await assert.rejects(ensureTerms(cliSession({ termsAccepted: false }), { interactive: false }), (e) => e instanceof Exit && e.code === EXIT.agreementRequired)
  assert.equal(await ensureTerms(cliSession({ termsAccepted: false }), { interactive: false, soft: true }), 'needed')
})

test('readiness is read from the account: signed out, Terms to accept, then ready', async () => {
  const out = await readiness(null, { cwd: PROJECT })
  assert.equal(out.signedIn, false)
  assert.deepEqual(out.checks.find((c) => c.id === 'signIn'), { id: 'signIn', label: 'Signed in', state: 'todo', detail: 'not signed in here', fix: 'npx sekura@latest login', required: true })
  sekura({ getAccount: [{ email: 'dev@example.test', termsAccepted: false, emailVerified: true }], listRepositories: [one], getPlans: [{ plans: [] }], getBilling: [{ cards: [] }] })
  const todo = await readiness(KEY, { cwd: PROJECT })
  assert.equal(todo.signedIn, true)
  assert.equal(todo.ready, false)
  assert.equal(todo.checks.find((c) => c.id === 'terms').fix, 'npx sekura@latest terms')
  assert.deepEqual(todo.repositories, ['acme/web'])
  sekura({ getAccount: [{ email: 'dev@example.test', termsAccepted: true, emailVerified: true }], listRepositories: [one], getPlans: [{ plans: [] }], getBilling: [{ cards: [] }] })
  const ready = await readiness(KEY, { cwd: PROJECT })
  assert.equal(ready.ready, true)
  assert.deepEqual(ready.checks.filter((c) => c.required).map((c) => c.state), ['ready', 'ready', 'ready', 'ready', 'ready'])
})

test('the one question says what will happen', () => {
  assert.equal(summary({ names: ['Claude Code', 'Cursor', 'OpenAI Codex'], scope: 'user', skill: true, signIn: 'sign-in' }),
    'Connect Claude Code, Cursor and OpenAI Codex? (every project, with skill, sign in with GitHub)')
  assert.equal(summary({ names: ['Cursor'], scope: 'project', skill: false, signIn: null }), 'Connect Cursor? (this project only, no skill)')
  assert.equal(summary({ names: ['Cursor', 'Zed'], scope: 'user', skill: true, signIn: 'saved' }), 'Connect Cursor and Zed? (every project, with skill, saved sign-in)')
})

test('the plan before the sign-in shows a placeholder for the key, and a placeholder is never written', () => {
  const plan = buildPlan({ tools: ['tools-cursor', 'tools-goose'], scope: 'user', skill: false, cwd: PROJECT, key: PENDING_KEY })
  const cursor = plan.steps.find((s) => s.tool?.id === 'tools-cursor')
  assert.ok(describeStep(cursor).includes('Bearer <your key, after sign-in>'), describeStep(cursor))
  const r = applyStep(cursor)
  assert.equal(r.status, 'failed')
  assert.ok(!existsSync(join(HOME, '.cursor', 'mcp.json')), 'nothing was written')
  assert.equal(applyStep(plan.steps.find((s) => s.tool?.id === 'tools-goose')).status, 'failed')
})

test('a dry run never signs in and never needs a key', async () => {
  mkdirSync(join(HOME, '.cursor'), { recursive: true })
  const calls = []
  globalThis.fetch = async (url) => { calls.push(String(url)); throw new Error('no network in a dry run') }
  const r = await runInit({ dryRun: true, scope: 'user', tools: 'cursor', cwd: PROJECT, verify: false })
  assert.equal(r.written, 0)
  assert.deepEqual(calls, [])
  assert.ok(!existsSync(join(HOME, '.cursor', 'mcp.json')))
})

test('every tool has a next step; one with nothing specific gets the plain line', () => {
  for (const t of TOOLS) assert.ok(nextStep(t).length > 10, t.id)
  assert.match(nextStep(toolById('tools-cursor')), /restart Cursor \(or reload MCP servers in Settings → MCP\)/)
  assert.match(nextStep(toolById('tools-claude')), /start a new Claude Code session, then type \/sekura/)
  assert.match(nextStep(toolById('tools-copilot')), /reload the VS Code window/)
  assert.match(nextStep(toolById('tools-codex')), /start a new codex session/)
  assert.equal(nextStep(toolById('tools-jetbrains')), NEXT('JetBrains Junie'))
})

test('the CLI offers no free scan in its own words: only a quote from Sekura can say one is free', () => {
  const dist = new URL('../dist/', import.meta.url)
  const files = readdirSync(dist, { recursive: true }).filter((f) => String(f).endsWith('.js'))
  assert.ok(files.length > 5)
  for (const f of files) assert.doesNotMatch(readFileSync(new URL(String(f), dist), 'utf8'), /free (first )?scan/i, String(f))
})

// findsekura signed in and saw Tikka's repository: the App was installed on
// sekura-ai, where findsekura collaborates, and that counted as installed, so
// the App was never offered for findsekura (29 November 2026).
test("a person whose own account lacks the App is told so, even when another account's repositories are reachable", async () => {
  const { ensureApp } = await import('../dist/steps.js')
  const lines = []
  const write = process.stderr.write.bind(process.stderr)
  process.stderr.write = (s) => { lines.push(String(s)); return true }
  try {
    sekura({ getAccount: [{ termsAccepted: true }], listRepositories: [one] })
    const app = await ensureApp({ ...cliSession(), githubLogin: 'findsekura' }, { interactive: false, soft: true })
    assert.equal(app.found, true, 'the reachable repositories still count')
    assert.match(lines.join(''), /not installed on findsekura yet/)
    assert.match(lines.join(''), /through acme, where you collaborate/)
    lines.length = 0
    sekura({ getAccount: [{ termsAccepted: true }], listRepositories: [one] })
    await ensureApp({ ...cliSession(), githubLogin: 'acme' }, { interactive: false, soft: true })
    assert.doesNotMatch(lines.join(''), /not installed on/, 'the App on the person\'s own account says nothing')
  } finally { process.stderr.write = write }
})

test.after(() => { rmSync(HOME, { recursive: true, force: true }); rmSync(PROJECT, { recursive: true, force: true }) })
