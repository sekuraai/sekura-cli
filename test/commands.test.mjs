// Tools whose configuration only their own command can change or read
// (Factory Droid, OpenAI Codex), against stand-ins on PATH that keep their
// entry in a file: a taken name is removed and added again, a tool that
// will not remove it gets the exact commands, `status` asks the tool's own
// list, a tool already signed in is not signed in again, and uninstall
// says which files it will delete. The stand-ins are shell scripts, so
// these run on macOS and Linux only. Run after `npm run build`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const skip = process.platform === 'win32' ? 'the stand-in tools are shell scripts' : false
const HOME = mkdtempSync(join(tmpdir(), 'sekura-cmd-home-'))
const PROJECT = mkdtempSync(join(tmpdir(), 'sekura-cmd-project-'))
const BIN = mkdtempSync(join(tmpdir(), 'sekura-cmd-bin-'))
process.env.SEKURA_HOME = HOME
process.env.HOME = HOME
process.env.PATH = BIN
process.env.FAKE_DIR = BIN
delete process.env.XDG_CONFIG_HOME
delete process.env.SEKURA_API_KEY
delete process.env.SEKURA_ENDPOINT

// Builtins only: PATH holds nothing but these scripts.
const tool = (name, list) => writeFileSync(join(BIN, name), `#!/bin/sh
d="$FAKE_DIR"
echo "$*" >> "$d/${name}.calls"
case "$1 $2" in
  "mcp add")
    if [ -s "$d/${name}.entry" ]; then
      echo "Error: could not add MCP server $3." >&2
      echo "To overwrite this configuration, please first remove the existing server with: /mcp remove $3" >&2
      exit 1
    fi
    if [ "$4" = "--url" ]; then echo "$3 $5" > "$d/${name}.entry"; else echo "$3 $4" > "$d/${name}.entry"; fi
    exit 0 ;;
  "mcp remove")
    if [ -f "$d/${name}.noremove" ]; then echo "Error: remove failed" >&2; exit 1; fi
    : > "$d/${name}.entry"
    exit 0 ;;
  "mcp list")
${list}
    exit 0 ;;
  "mcp login") exit 0 ;;
esac
exit 2
`, { mode: 0o755 })

// Droid lists "name  url"; Codex lists a table with an Auth column.
tool('droid', `    if [ -s "$d/droid.entry" ]; then while IFS= read -r l; do echo "$l (http)"; done < "$d/droid.entry"; else echo "No MCP servers configured."; fi`)
tool('codex', `    if [ -s "$d/codex.entry" ]; then
      echo "Name    Url    Bearer Token Env Var    Status    Auth"
      while IFS= read -r l; do echo "$l    -    enabled    $(if [ -f "$d/codex.oauth" ]; then echo OAuth; else echo Not logged in; fi)"; done < "$d/codex.entry"
    else echo "No MCP servers configured yet. Try codex mcp add my-tool -- my-command."; fi`)

const entry = (name) => (existsSync(join(BIN, `${name}.entry`)) ? readFileSync(join(BIN, `${name}.entry`), 'utf8').trim() : '')
const calls = (name) => (existsSync(join(BIN, `${name}.calls`)) ? readFileSync(join(BIN, `${name}.calls`), 'utf8').trim().split('\n') : [])
const reset = () => { for (const f of ['droid.entry', 'droid.calls', 'droid.noremove', 'codex.entry', 'codex.calls', 'codex.oauth']) rmSync(join(BIN, f), { force: true }) }

let said = ''
const write = process.stderr.write.bind(process.stderr)
process.stderr.write = (s, ...rest) => { said += String(s); return write(s, ...rest) }

const { ENDPOINT } = await import('../dist/catalogue.js')
const { buildPlan } = await import('../dist/plan.js')
const { runInit } = await import('../dist/commands/init.js')
const { runStatus } = await import('../dist/commands/status.js')
const { runUninstall } = await import('../dist/commands/uninstall.js')

test('Droid on an old address is removed and added again', { skip }, async () => {
  reset()
  writeFileSync(join(BIN, 'droid.entry'), 'sekura https://old.example/mcp\n')
  said = ''
  const r = await runInit({ yes: true, scope: 'user', tools: 'factory', skill: false, cwd: PROJECT, verify: false })
  assert.equal(r.failed, 0)
  assert.equal(r.byHand, 0)
  assert.equal(entry('droid'), `sekura ${ENDPOINT}`)
  assert.deepEqual(calls('droid').filter((c) => !c.startsWith('mcp list')), [`mcp add sekura ${ENDPOINT} --type http`, 'mcp remove sekura', `mcp add sekura ${ENDPOINT} --type http`])
})

test('Droid already on this address reads "already set up"', { skip }, async () => {
  rmSync(join(BIN, 'droid.calls'), { force: true })
  said = ''
  const r = await runInit({ yes: true, scope: 'user', tools: 'factory', skill: false, cwd: PROJECT, verify: false })
  assert.equal(r.written, 0)
  assert.match(said, /already set up/)
  assert.ok(!calls('droid').includes('mcp remove sekura'))
})

test('a Droid that will not remove its entry gets the exact commands to run', { skip }, async () => {
  reset()
  writeFileSync(join(BIN, 'droid.entry'), 'sekura https://old.example/mcp\n')
  writeFileSync(join(BIN, 'droid.noremove'), '')
  said = ''
  const r = await runInit({ yes: true, scope: 'user', tools: 'factory', skill: false, cwd: PROJECT, verify: false })
  assert.equal(r.byHand, 1)
  assert.match(said, /droid already has a sekura entry and did not remove it/)
  assert.ok(said.includes('      droid mcp remove sekura    (or, inside the tool: /mcp remove sekura)'), said)
  assert.ok(said.includes(`      droid mcp add sekura ${ENDPOINT} --type http`), said)
})

test('status asks each tool\'s own list, and says when nothing is connected', { skip }, async () => {
  reset()
  said = ''
  await runStatus({ cwd: PROJECT, verify: false })
  assert.match(said, /OpenAI Codex: not connected/)
  assert.match(said, /Factory Droid: not connected/)
  assert.doesNotMatch(said, /ask it/)
  assert.match(said, /Nothing on this machine is connected to Sekura\./)

  writeFileSync(join(BIN, 'codex.entry'), `sekura ${ENDPOINT}\n`)
  writeFileSync(join(BIN, 'droid.entry'), 'sekura https://elsewhere.example/mcp\n')
  said = ''
  await runStatus({ cwd: PROJECT, verify: false })
  assert.match(said, /OpenAI Codex: connected/)
  assert.match(said, /Factory Droid: not connected/, 'an entry at another address is not this connection')
  assert.doesNotMatch(said, /Nothing on this machine/)
})

test('a tool whose list cannot be read keeps today\'s wording, and never fails', { skip }, async () => {
  reset()
  writeFileSync(join(BIN, 'droid'), '#!/bin/sh\nexit 3\n', { mode: 0o755 })
  said = ''
  await runStatus({ cwd: PROJECT, verify: false })
  assert.match(said, /Factory Droid: kept by the tool itself; ask it/)
  assert.doesNotMatch(said, /Nothing on this machine/)
  rmSync(join(BIN, 'droid'))
  said = ''
  await runStatus({ cwd: PROJECT, verify: false })
  assert.doesNotMatch(said, /Factory Droid/, 'droid is no longer here, so it is not detected')
})

test('init never runs a tool\'s own sign-in: Codex is connected and its one command is printed', { skip }, async () => {
  reset()
  said = ''
  const r = await runInit({ yes: true, scope: 'user', tools: 'codex', skill: false, cwd: PROJECT, verify: false })
  assert.equal(r.failed, 0)
  assert.equal(entry('codex'), `sekura ${ENDPOINT}`)
  assert.ok(calls('codex').includes(`mcp add sekura --url ${ENDPOINT}`))
  assert.ok(!calls('codex').some((c) => c.startsWith('mcp login')), 'no browser sign-in is started for the tool')
  assert.match(said, /Sign in once per tool:/)
  assert.match(said, /OpenAI Codex: run codex mcp login sekura/)
  assert.equal(buildPlan({ tools: ['tools-codex'], scope: 'user', skill: false, cwd: PROJECT }).steps.length, 1)
})

test('uninstall names each skill file by its full path before anything is removed', { skip }, async () => {
  reset()
  writeFileSync(join(BIN, 'claude'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  said = ''
  await runUninstall({ yes: true, scope: 'user', cwd: PROJECT })
  const review = said.slice(said.indexOf('This will remove Sekura from:'), said.indexOf('and change nothing else.'))
  assert.ok(review.includes(`skill: ${join(HOME, '.agents', 'skills', 'sekura', 'SKILL.md')}`), review)
  assert.ok(review.includes(`skill: ${join(HOME, '.claude', 'skills', 'sekura', 'SKILL.md')}`), review)
  assert.doesNotMatch(review, /· skill\n/)
  assert.match(review, /OpenAI Codex: runs codex mcp remove sekura/)
  rmSync(join(BIN, 'claude'))
})

test.after(() => { for (const d of [HOME, PROJECT, BIN]) rmSync(d, { recursive: true, force: true }) })

// A yes/no question wider than the terminal left the cursor mid-word (29
// November 2026, twice). ask() prints a long question above, wrapped here, and
// asks the short form; this pins the wrap so no line runs past the width.
test('wrapWords keeps every line inside the width and loses no word', async () => {
  const { wrapWords } = await import('../dist/ui.js')
  const q = 'Sign in to Sekura once you have reviewed the plan, so your tools do not have to and your account is set up here?'
  const lines = wrapWords(q, 40)
  assert.ok(lines.length > 1)
  for (const l of lines) assert.ok(l.length <= 40, l)
  assert.equal(lines.join(' '), q)
})

// The server's quote is written for an agent. In a terminal it read "the
// person must read and agree ... Show it to them as it stands" (29 November
// 2026). These are the server's own sentences (sekura-www src/connector).
test('personText speaks to the reader, not about them', async () => {
  const { personText } = await import('../dist/commands/shared.js')
  const lead = 'Before Sekura scans o/r, the person must read and agree to the authorization below. Show it to them as it stands, with the price and how it is paid, and ask whether they agree. Nothing has been started or charged.'
  assert.equal(personText(lead), 'Before Sekura scans o/r: read the authorization below, and agree only if it is right. Nothing has been started or charged.')
  const plan = 'Before Sekura puts o/r on Weekly, the person must read and agree to the authorization below. Show it to them as it stands, with the price, how it is paid and the schedule, and ask whether they agree. Nothing has been started or charged.'
  assert.doesNotMatch(personText(plan), /the person|Show it to them/)
  const now = 'Before Sekura starts an on-demand scan of o/r, show the person what it does below and ask whether they agree. Nothing has been started or charged.'
  assert.equal(personText(now), 'Sekura would start an on-demand scan of o/r. Here is what it does. Nothing has been started or charged.')
  const free = "This account's free first scan is still available: the person starts it themselves by running `npx sekura@latest` in a terminal, or at https://dev.sekura.ai/app/start. It is not started through a connected tool, and confirming here buys a one-time scan at $10 instead."
  assert.equal(personText(free), 'Your first scan is still free, at https://dev.sekura.ai/app/start. Agreeing here buys a one-time scan at $10 instead.')
})

// A wrapped line started its second half at column 0 (29 November 2026).
test('wrapLine keeps the indent on every continuation line, under the text of a bullet', async () => {
  const { wrapLine } = await import('../dist/ui.js')
  const a = wrapLine('  Sets up Sekura in your coding tools and gets your first scan ready.', 40)
  assert.ok(a.length > 1)
  for (const l of a) { assert.ok(l.startsWith('  ') && !l.startsWith('   '), JSON.stringify(l)); assert.ok(l.length <= 40) }
  const b = wrapLine('  · Then: Terms, GitHub App, a repository, your first scan (quoted before it starts)', 40)
  for (const l of b.slice(1)) assert.ok(l.startsWith('    ') && !l.startsWith('     '), JSON.stringify(l))
  assert.equal(b.join(' ').replace(/\s+/g, ' ').trim(), '· Then: Terms, GitHub App, a repository, your first scan (quoted before it starts)')
  assert.deepEqual(wrapLine('  short', 40), ['  short'])
})

// The quote printed as the server's one block for an agent, marker lines and
// all (29 November 2026). quoteLines lays it out and keeps the wording.
test('quoteLines lays out the facts and the authorization, words unchanged', async () => {
  const { quoteLines } = await import('../dist/commands/shared.js')
  const text = [
    'Before Sekura scans o/r, the person must read and agree to the authorization below. Show it to them as it stands, with the price, and ask whether they agree. Nothing has been started or charged.',
    '', 'Repository: o/r', "Price: nothing. This is the account's free first scan: no card is needed and nothing is charged.",
    'Authorization wording, version single-scan-2026-11-a:', '',
    'single_scan:single-scan-2026-11-a', 'Authorization to test', '-- you warrant --', 'a) I own this repository.',
    '-- sekura commits (rules of engagement) --', '1. We prove each finding.', '-- affirmation --', 'I confirm (a).', '',
    'If the person agrees, call startScan with repository "o/r".',
  ].join('\n')
  const out = quoteLines(text)
  assert.deepEqual(out, [
    'Before Sekura scans o/r: read the authorization below, and agree only if it is right.',
    'Nothing has been started or charged.', '',
    'Repository   o/r', 'Price        Free, your first scan (no card needed)', '',
    'Authorization to test', '', 'You confirm', '  a) I own this repository.', '', 'Sekura commits', '  1. We prove each finding.', '', 'I confirm (a).', '',
    'Version single-scan-2026-11-a',
  ])
})

test('a stale-wording refusal reads as a next step for the person', async () => {
  const { personText } = await import('../dist/commands/shared.js')
  const said = 'The authorization wording has changed since it was shown: the current version is single-scan-2026-11-a. Nothing was started. Call quoteScan again to get the current text, show it to the person, and confirm with startScan and disclosureVersion "single-scan-2026-11-a" only once they agree. https://dev.sekura.ai/app'
  assert.equal(personText(said), 'The authorization wording changed since you saw it. Nothing was started. Run the same command again to see the current wording.')
})

// Plan changes from the CLI (29 November 2026): "plan change" exists, quotes
// through quotePlanChange, and the skill teaches /sekura change.
test('plan change quotes a move between the monthly plans, and the skill names it', async () => {
  const { planCommand } = await import('../dist/commands/plans.js')
  const change = planCommand.commands.find((c) => c.name() === 'change')
  assert.ok(change, 'sekura plan change exists')
  assert.ok(change.options.some((o) => o.long === '--to'))
  const src = readFileSync(new URL('../dist/commands/plans.js', import.meta.url), 'utf8')
  assert.match(src, /op: 'quotePlanChange'/)
  const skill = readFileSync(new URL('../skills/sekura/SKILL.md', import.meta.url), 'utf8')
  assert.match(skill, /`change <owner\/repo>`: move the repository to the other monthly plan/)
  assert.match(skill, /\/sekura change <owner\/repo>/)
})
