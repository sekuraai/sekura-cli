// Varsha's test v5 on dev (30 November 2026), the command-line findings:
// the quote's table split by the promotion-code line (F6), a "To wait for it
// again" command that broke when pasted (F6), a first question that wrapped
// with many tools (F3), uninstall's red crosses for tools that had nothing to
// remove, and a wait that read a lost sign-in as "No payment yet". Run after
// `npm run build`.

import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const plain = (s) => s.replace(/\x1b\[[0-9;]*m/g, '')

test('the promotion-code line follows the quote table instead of splitting it', async () => {
  const { quoteLines } = await import('../dist/commands/shared.js')
  const text = [
    'Before Sekura scans o/r: read the authorization below. Nothing has been started or charged.',
    '',
    'Repository: o/r',
    'Price: $10 (one-time scan).',
    'Free with the code NPMSCAN: this is the account\'s first scan. Enter the code on the Stripe page that opens and the $10 becomes $0; without it the scan costs $10.',
    'Payment: a Stripe Checkout page',
  ].join('\n')
  const out = quoteLines(text).map(plain)
  const table = out.filter((l) => /^(Repository|Price|Payment) +\S/.test(l))
  assert.equal(table.length, 3, out.join('\n'))
  const col = (l) => l.search(/ {3}\S/)
  assert.ok(table.every((l) => col(l) === col(table[0])), `one alignment: ${table.join(' | ')}`)
  const code = out.findIndex((l) => l.startsWith('Free with the code'))
  assert.ok(code > out.findIndex((l) => l.startsWith('Payment')), 'after the table')
})

test('first scan: the code sentence is found for the step above the question, and not repeated in the quote', async () => {
  const { quoteLines, freeCodeLine } = await import('../dist/commands/shared.js')
  const text = [
    'Before Sekura scans o/r: read the authorization below. Nothing has been started or charged.',
    '',
    'Repository: o/r',
    'Price: $10 (one-time scan).',
    'Free with the code NPMSCAN: this is your first scan. Enter the code on the Stripe page that opens and the $10 becomes $0; without it the scan costs $10.',
    'Payment: a Stripe Checkout page',
  ].join('\n')
  assert.match(freeCodeLine(text, 'o/r'), /^Free with the code NPMSCAN: /)
  const out = quoteLines(text, 'o/r', { freeShown: true }).map(plain)
  assert.ok(!out.some((l) => l.startsWith('Free with the code')), out.join('\n'))
  assert.equal(out.filter((l) => /^(Repository|Price|Payment) +\S/.test(l)).length, 3)
  assert.equal(freeCodeLine('Repository: o/r\nPrice: $25'), null)
})

test('many tools: the question stays short and the names go above it', async () => {
  const { summaryParts } = await import('../dist/commands/init.js')
  const names = ['Claude Code', 'Cursor', 'Antigravity', 'Codex', 'Windsurf']
  const p = summaryParts({ names, scope: 'user', skill: true, signIn: 'sign-in' })
  assert.equal(p.question, 'Connect these 5 tools?')
  assert.match(p.details, /Claude Code, Cursor, Antigravity, Codex, Windsurf/)
  const few = summaryParts({ names: names.slice(0, 2), scope: 'user', skill: true, signIn: null })
  assert.equal(few.question, 'Connect Claude Code and Cursor?')
})

const shellStandIns = process.platform === 'win32' ? 'the stand-in tools are shell scripts' : false
const batchStandIns = process.platform === 'win32' ? false : 'the stand-in tools are Windows batch files'

test('a batch shim is run through cmd with every word quoted, and a word cmd would expand is refused', async () => {
  const { batchCommandLine } = await import('../dist/writers.js')
  assert.equal(
    batchCommandLine('C:\\Users\\a b\\npm\\codex.cmd', ['mcp', 'add', 'sekura', '--url', 'https://sekura.ai/mcp?a=1&b=2']),
    '""C:\\Users\\a b\\npm\\codex.cmd" "mcp" "add" "sekura" "--url" "https://sekura.ai/mcp?a=1&b=2""',
  )
  assert.equal(batchCommandLine('C:\\t\\droid.cmd', ['C:\\dir\\']), '""C:\\t\\droid.cmd" "C:\\dir\\\\""')
  assert.equal(batchCommandLine('C:\\t\\droid.cmd', ['%PATH%']), null)
  assert.equal(batchCommandLine('C:\\t\\droid.cmd', ['a" & calc & "']), null)
  assert.equal(batchCommandLine('C:\\t\\droid.cmd', ['a\nb']), null)
})

test('on Windows a tool installed as a .cmd shim is run, and its answer read', { skip: batchStandIns }, async () => {
  const { remove } = await import('../dist/writers.js')
  const bin = mkdtempSync(join(tmpdir(), 'sekura v5 shim-'))
  writeFileSync(join(bin, 'droid-standin.cmd'), '@echo off\r\necho Server "sekura" not found in configuration 1>&2\r\nexit /b 1\r\n')
  writeFileSync(join(bin, 'fine-standin.cmd'), '@echo off\r\nif not "%~3"=="sekura" exit /b 1\r\nexit /b 0\r\n')
  assert.equal(remove({ kind: 'command', bin: join(bin, 'droid-standin'), add: [], remove: ['mcp', 'remove', 'sekura'] }).status, 'absent')
  assert.equal(remove({ kind: 'command', bin: join(bin, 'fine-standin'), add: [], remove: ['mcp', 'remove', 'sekura'] }).status, 'ran')
})

test('a tool\'s remove command that finds nothing of Sekura\'s is "nothing to remove", not a failure', { skip: shellStandIns }, async () => {
  const { remove } = await import('../dist/writers.js')
  const bin = mkdtempSync(join(tmpdir(), 'sekura-v5-bin-'))
  const droid = join(bin, 'droid-standin')
  writeFileSync(droid, '#!/bin/sh\necho \'Server "sekura" not found in configuration\' >&2\nexit 1\n')
  chmodSync(droid, 0o755)
  const broken = join(bin, 'broken-standin')
  writeFileSync(broken, '#!/bin/sh\necho "permission denied writing config" >&2\nexit 1\n')
  chmodSync(broken, 0o755)
  assert.equal(remove({ kind: 'command', bin: droid, add: [], remove: ['mcp', 'remove', 'sekura'] }).status, 'absent')
  assert.equal(remove({ kind: 'command', bin: broken, add: [], remove: ['mcp', 'remove', 'sekura'] }).status, 'failed')
})

test('a wait ends at once when Sekura no longer accepts the key, instead of timing out as "no payment"', async () => {
  const { waitFor } = await import('../dist/ui.js')
  const { SignedOut } = await import('../dist/api.js')
  let calls = 0
  await assert.rejects(
    waitFor('waiting', async () => { calls++; throw new SignedOut('connection is no longer valid') }, { timeoutMs: 5000, intervalMs: 10, skipOnEnter: false }),
    (e) => e.name === 'SignedOut',
  )
  assert.equal(calls, 1)
  let blips = 0
  const r = await waitFor('waiting', async () => { if (++blips < 3) throw new Error('fetch failed'); return true }, { timeoutMs: 5000, intervalMs: 10, skipOnEnter: false })
  assert.equal(r, 'done', 'a network blip is still asked again')
})

test('pay --plan <id> alone is accepted, and "pay" with neither asks for the plan id', async () => {
  const { runPay } = await import('../dist/commands/pay.js')
  process.env.SEKURA_HOME = mkdtempSync(join(tmpdir(), 'sekura-v5-home-'))
  const lines = []
  const orig = process.stderr.write.bind(process.stderr)
  const origLog = console.log
  process.stderr.write = (s) => { lines.push(String(s)); return true }
  console.log = (...a) => lines.push(a.join(' '))
  try {
    assert.equal(await runPay(undefined, {}), 1)
    assert.match(plain(lines.join('')), /pay --plan <id>/)
    lines.length = 0
    // Not signed in here: it gets past the link check to the sign-in check.
    assert.equal(await runPay(undefined, { plan: 'p_1' }), 4)
    assert.doesNotMatch(plain(lines.join('')), /Checkout link Sekura answered|Not a Stripe Checkout/)
  } finally { process.stderr.write = orig; console.log = origLog }
})

test('pay --plan run after the payment landed reports the scan already running, not "within a few minutes"', async () => {
  const { paymentState } = await import('../dist/payment.js')
  const scan = { id: 'sc_1', status: 'running' }
  const before = { id: 'p_1', status: 'active', plan: 'once', lastScan: scan }
  assert.equal(paymentState(before, { ...before }).kind, 'started')
  assert.equal(paymentState(before, { ...before, lastScan: { id: 'sc_1', status: 'done' } }).kind, 'paid', 'a finished scan is not this payment\'s')
  const pending = { id: 'p_1', status: 'pending', plan: 'once', lastScan: null }
  assert.equal(paymentState(pending, { ...pending, status: 'active', lastScan: scan }).kind, 'started')
})

test('--card with --confirm is refused, not silently ignored: the payment is part of the quote', async () => {
  const { spawnSync } = await import('node:child_process')
  const home = mkdtempSync(join(tmpdir(), 'sekura-card-'))
  const r = spawnSync('node', [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), '--endpoint', 'http://127.0.0.1:9', 'plan', 'start', 'o/r', '--confirm', 'q_x', '--card', 'default'], { env: { ...process.env, HOME: home, SEKURA_HOME: home, SEKURA_API_KEY: 'sek_test_x' }, encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.match(`${r.stdout}${r.stderr}`, /--card goes with --quote/)
})
