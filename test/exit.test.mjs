import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { EXIT, Exit, exitCodeFor, messageFor, toExit } = await import('../dist/exit.js')
const { SignedOut, ToolError } = await import('../dist/api.js')

const CLI = join(fileURLToPath(new URL('../dist/', import.meta.url)), 'cli.js')

test('the exit codes are the documented ones', () => {
  assert.deepEqual(EXIT, { done: 0, error: 1, stoppedWaiting: 2, declined: 3, notSignedIn: 4, accountNotReady: 5, agreementRequired: 6, paymentNeedsBrowser: 7 })
})

test('an error maps to its exit code: signed out 4, account not ready 5, payment 7, anything else 1', () => {
  assert.equal(exitCodeFor(new Exit(EXIT.declined, 'no')), 3)
  assert.equal(exitCodeFor(new SignedOut('revoked')), 4)
  assert.equal(exitCodeFor(new ToolError({ op: 'getAccount', code: 'invalid_token', message: 'x' })), 4)
  assert.equal(exitCodeFor(new ToolError({ op: 'GET /terms', code: 'refused', message: 'x', status: 401 })), 4)
  for (const code of ['consent_required', 'no_repositories', 'not_granted', 'account_not_ready', 'github_sign_in_expired']) {
    assert.equal(exitCodeFor(new ToolError({ op: 'quoteScan', code, message: 'x' })), 5, code)
  }
  assert.equal(exitCodeFor(new ToolError({ op: 'startScan', code: 'payment_required', message: 'x' })), 7)
  assert.equal(exitCodeFor(new ToolError({ op: 'startScan', code: 'amount_changed', message: 'x' })), 1)
  assert.equal(exitCodeFor(new Error('boom')), 1)
})

test('a refusal is said with its link, a signed-out key with what to run', () => {
  assert.equal(messageFor(new ToolError({ op: 'quoteScan', code: 'no_repositories', message: 'Install the App.', link: 'https://github.com/apps/sekura' })), 'Install the App. https://github.com/apps/sekura')
  const gone = messageFor(new SignedOut('this connection is no longer valid (it may have been revoked under Settings → Agents and API keys); connect Sekura again'))
  assert.equal(gone, 'Your saved Sekura key no longer works; it may have been revoked under Settings → Agents and API keys. To sign in again, run npx sekura@latest login.')
  assert.ok(!/\(.*\(/.test(gone), 'no brackets inside brackets')
  const exit = toExit(new ToolError({ op: 'startScan', code: 'payment_required', message: 'Pay first.', data: { checkoutUrl: 'https://checkout.stripe.com/c/pay/cs_1', planId: 'plan_1' } }))
  assert.equal(exit.code, 7)
  assert.equal(exit.data.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_1')
  assert.equal(exit.data.planId, 'plan_1')
  assert.equal(exit.data.code, 'payment_required')
})

test('a command that needs a sign-in exits 4 from the CLI, and prints nothing on stdout', () => {
  const HOME = mkdtempSync(join(tmpdir(), 'sekura-exit-home-'))
  const env = { PATH: '', SEKURA_HOME: HOME, HOME, XDG_CONFIG_HOME: join(HOME, '.config') }
  for (const args of [['scan', 'acme/api'], ['scans'], ['findings', 'ss-1'], ['report', 'ss-1'], ['plans'], ['plan', 'run', 'acme/api']]) {
    const r = spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', env })
    assert.equal(r.status, 4, `${args.join(' ')}: ${r.stderr}`)
    assert.equal(r.stdout, '', args.join(' '))
    assert.match(r.stderr, /npx sekura@latest login/, args.join(' '))
  }
  rmSync(HOME, { recursive: true, force: true })
})
