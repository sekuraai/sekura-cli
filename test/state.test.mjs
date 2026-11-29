import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir, platform } from 'node:os'
import { dirname, join } from 'node:path'

const HOME = mkdtempSync(join(tmpdir(), 'sekura-state-home-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_ENDPOINT
delete process.env.SEKURA_API_KEY

const { ENDPOINT, credentialsPath } = await import('../dist/catalogue.js')
const { QUOTE_TTL_MS, statePath, readState, defaultRepository, setDefaultRepository, saveQuote, findQuote, dropQuote } = await import('../dist/state.js')

const DEV = 'https://dev.sekura.ai/mcp'
const quote = (quoteId, extra = {}) => ({
  quoteId, op: 'quoteScan', args: { repository: 'acme/api' }, confirmOperation: 'startScan',
  confirmArguments: { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 }, amountCents: 1000, price: '$10', text: 'A one-time scan of acme/api.', ...extra,
})

test('the state file sits beside the credentials, readable by its owner only', () => {
  assert.equal(statePath(), join(dirname(credentialsPath()), 'state.json'))
  setDefaultRepository('acme/api')
  if (platform() !== 'win32') {
    assert.equal(statSync(statePath()).mode & 0o777, 0o600)
    assert.equal(statSync(dirname(statePath())).mode & 0o777, 0o700)
  }
})

test('the default repository is kept per server, and cleared by null', () => {
  assert.equal(defaultRepository(), 'acme/api')
  assert.equal(defaultRepository(DEV), null, 'another server has its own')
  setDefaultRepository('acme/dev', DEV)
  assert.equal(defaultRepository(DEV), 'acme/dev')
  assert.equal(defaultRepository(), 'acme/api')
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(statePath(), 'utf8')).servers).sort(), [DEV, ENDPOINT].sort())
  setDefaultRepository(null, DEV)
  assert.equal(defaultRepository(DEV), null)
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(statePath(), 'utf8')).servers), [ENDPOINT])
})

test('a saved quote is found for fifteen minutes, on its own server only, and can be dropped', () => {
  const before = Date.now()
  const saved = saveQuote(quote('q_one'))
  assert.equal(QUOTE_TTL_MS, 15 * 60_000)
  assert.ok(Date.parse(saved.expiresAt) >= before + QUOTE_TTL_MS && Date.parse(saved.expiresAt) <= Date.now() + QUOTE_TTL_MS)
  const found = findQuote('q_one')
  assert.equal(found.status, 'found')
  assert.deepEqual(found.quote.confirmArguments, { repository: 'acme/api', disclosureVersion: 'v3', amountCents: 1000 })
  assert.equal(findQuote('q_one', DEV).status, 'unknown')
  assert.equal(findQuote('q_other').status, 'unknown')
  dropQuote('q_one')
  assert.equal(findQuote('q_one').status, 'unknown')
  assert.equal(defaultRepository(), 'acme/api', 'the default repository is untouched')
})

test('an expired quote is reported as expired, then swept on the next write; the server\'s own expiry is kept', () => {
  const soon = new Date(Date.now() + 60_000).toISOString()
  assert.equal(saveQuote(quote('q_server', { expiresAt: soon })).expiresAt, soon)
  const file = JSON.parse(readFileSync(statePath(), 'utf8'))
  file.servers[ENDPOINT].quotes.q_old = { ...quote('q_old'), savedAt: '2026-11-28T10:00:00.000Z', expiresAt: '2026-11-28T10:15:00.000Z' }
  writeFileSync(statePath(), JSON.stringify(file))
  const old = findQuote('q_old')
  assert.equal(old.status, 'expired')
  assert.equal(old.quote.expiresAt, '2026-11-28T10:15:00.000Z')
  saveQuote(quote('q_new'))
  assert.equal(findQuote('q_old').status, 'unknown')
  assert.equal(findQuote('q_server').status, 'found')
  assert.equal(findQuote('q_new').status, 'found')
})

test('a broken state file reads as empty and is written over', () => {
  writeFileSync(statePath(), 'not json')
  assert.deepEqual(readState(), {})
  assert.equal(defaultRepository(), null)
  setDefaultRepository('acme/web')
  assert.equal(defaultRepository(), 'acme/web')
})

test.after(() => { rmSync(HOME, { recursive: true, force: true }) })
