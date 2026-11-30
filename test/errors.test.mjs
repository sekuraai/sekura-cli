import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const { reach, refusal, serverTrouble, unreachable } = await import('../dist/errors.js')
const { COMMANDS, unknownCommand } = await import('../dist/origin.js')
const { unknownTools } = await import('../dist/commands/init.js')

const CLI = join(fileURLToPath(new URL('../dist/', import.meta.url)), 'cli.js')

test('a network failure reads as a plain sentence, not a stack', async () => {
  await assert.rejects(reach('http://127.0.0.1:1/', {}), (e) => e.message === unreachable())
  assert.match(unreachable(), /could not be reached\. Check your internet connection/)
})

test('a 5xx is a server problem with the support address; a 4xx names the reason', () => {
  assert.match(refusal({}, 502), /had a problem answering \(HTTP 502\).*support@sekura\.ai/)
  // A 5xx that names its reason says it (Varsha's v5 test, 30 November 2026).
  assert.match(refusal({ error: 'temporarily_unavailable', error_description: 'GitHub is not answering sign-ins just now; try again in a minute' }, 503), /GitHub is not answering sign-ins just now; try again in a minute \(HTTP 503\)/)
  assert.equal(refusal({}, 503), serverTrouble(503))
  assert.match(refusal({ error_description: 'client unknown' }, 400), /refused the sign-in: client unknown\. Run the command again/)
  assert.match(refusal({ error: 'invalid_grant' }, 400), /refused the sign-in: invalid_grant\./)
  assert.match(refusal({}, 400), /refused the sign-in: HTTP 400\./)
})

test('an unknown command is caught before commander; options and their values are skipped', () => {
  assert.equal(unknownCommand(['bogus', 'o/r']), 'bogus')
  assert.equal(unknownCommand(['init', '--tools', 'claude']), null)
  assert.equal(unknownCommand(['--endpoint', 'http://localhost:3000', 'login']), null)
  assert.equal(unknownCommand(['--version']), null)
  assert.equal(unknownCommand([]), null)
})

test('the CLI answers an unknown command with the commands and how to scan, and names no price', () => {
  const r = spawnSync(process.execPath, [CLI, 'bogus', 'owner/repo'], { encoding: 'utf8', env: { PATH: '' } })
  assert.equal(r.status, 1)
  const listed = /Unknown command bogus\. Commands: ([^\n]*)\./.exec(r.stderr)
  assert.ok(listed, r.stderr)
  assert.deepEqual(listed[1].split(', ').sort(), COMMANDS.filter((c) => c !== 'help').sort())
  assert.match(r.stderr, /npx sekura@latest scan owner\/repo/)
  assert.doesNotMatch(r.stderr, /\$\d|free (first )?scan/i)
})

test('every command the CLI registers is one unknownCommand lets through, with its aliases', () => {
  const r = spawnSync(process.execPath, [CLI, '--help'], { encoding: 'utf8', env: { PATH: '' } })
  assert.equal(r.status, 0, r.stderr)
  const section = r.stdout.slice(r.stdout.indexOf('Commands:'))
  const names = [...section.matchAll(/^  ([a-z]+(?:\|[a-z]+)*)\b/gm)].flatMap((m) => m[1].split('|'))
  for (const expected of ['init', 'login', 'logout', 'status', 'account', 'doctor', 'terms', 'repos', 'scan', 'scans', 'findings', 'report', 'plans', 'plan', 'billing', 'pay', 'uninstall']) {
    assert.ok(names.includes(expected), `${expected} is registered`)
  }
  for (const name of names) assert.equal(unknownCommand([name]), null, name)
  for (const name of COMMANDS) assert.ok(name === 'help' || names.includes(name), `${name} is listed but not registered`)
})

test('an option that takes a value never has its value read as the command', () => {
  assert.equal(unknownCommand(['--max-price', '10', 'scan', 'acme/api', '--yes']), null)
  assert.equal(unknownCommand(['-o', 'report.html', 'report', 'ss-1']), null)
  assert.equal(unknownCommand(['--confirm', 'q_abc', 'scan']), null)
  assert.equal(unknownCommand(['--tier', 'weekly', 'plan', 'start']), null)
  assert.equal(unknownCommand(['--terms-version', '3', '--text-hash', 'abc', 'terms', '--accept']), null)
  assert.equal(unknownCommand(['--limit', '5', 'scans']), null)
  assert.equal(unknownCommand(['--max-price', '10', 'bogus']), 'bogus')
})

test('pay and billing are commands, not strays', () => {
  assert.equal(unknownCommand(['billing', '--open']), null)
  assert.equal(unknownCommand(['pay', 'https://checkout.stripe.com/c/pay/cs_1', '--plan', 'plan_1']), null)
})

test('unknown --tools names are listed; known ones pass with or without the prefix', () => {
  assert.deepEqual(unknownTools(['claude', 'tools-cursor', 'nope']), ['nope'])
  assert.deepEqual(unknownTools([]), [])
})
