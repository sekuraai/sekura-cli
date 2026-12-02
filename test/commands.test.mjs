// Tools whose configuration only their own command can change or read
// (Factory Droid, OpenAI Codex), against stand-ins on PATH that keep their
// entry in a file: a taken name is removed and added again, a tool that
// will not remove it gets the exact commands, `status` asks the tool's own
// list, a tool already signed in is not signed in again, and uninstall
// says which files it will delete. The stand-ins are shell scripts, so
// these run on macOS and Linux only. Run after `npm run build`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync, existsSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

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
  // Tools not connected are counted, not listed (Varsha's 0.5.20 test, 1 December 2026).
  assert.doesNotMatch(said, /OpenAI Codex|Factory Droid/)
  assert.match(said, /2 supported tools found, not connected: npx sekura@latest init connects them/)
  assert.doesNotMatch(said, /ask it/)
  assert.match(said, /Nothing on this machine is connected to Sekura\./)

  writeFileSync(join(BIN, 'codex.entry'), `sekura ${ENDPOINT}\n`)
  writeFileSync(join(BIN, 'droid.entry'), 'sekura https://elsewhere.example/mcp\n')
  said = ''
  await runStatus({ cwd: PROJECT, verify: false })
  assert.match(said, /OpenAI Codex: connected/)
  assert.doesNotMatch(said, /Factory Droid/, 'an entry at another address is not this connection')
  assert.match(said, /1 other supported tool found, not connected/)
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

// Devin lists the servers it imports from Claude Code's ~/.claude.json, so
// after a Claude Code-only setup it read as connected though nothing was
// written to it (Varsha's test, 30 November 2026, R1). Its own files decide.
test('Devin is connected only when its own configuration has the entry, not when its list shows an import', { skip }, async () => {
  const { stepPresent } = await import('../dist/plan.js')
  const { devinFile } = await import('../dist/catalogue.js')
  writeFileSync(join(BIN, 'devin'), `#!/bin/sh\ncase "$1 $2" in\n  "mcp list") echo "sekura  ${ENDPOINT}  (claude: ~/.claude.json)"; exit 0 ;;\nesac\nexit 0\n`, { mode: 0o755 })
  try {
    const step = () => buildPlan({ tools: ['tools-devin'], scope: 'user', skill: false, cwd: PROJECT }).steps[0]
    assert.deepEqual(step().target.add.slice(0, 4), ['mcp', 'add', '-s', 'user'], 'added for every project, not the folder it was run in')
    assert.equal(stepPresent(step()), false, 'an entry imported from Claude Code is not one the CLI wrote')
    const own = devinFile(HOME, 'mcp_config.json')
    mkdirSync(dirname(own), { recursive: true })
    writeFileSync(own, JSON.stringify({ mcpServers: { sekura: { serverUrl: ENDPOINT } } }))
    assert.equal(stepPresent(step()), true)
    writeFileSync(own, JSON.stringify({ mcpServers: { sekura: { serverUrl: 'https://elsewhere.example/mcp' } } }))
    assert.equal(stepPresent(step()), false, 'an entry at another address is not this connection')
    rmSync(own)
  } finally { rmSync(join(BIN, 'devin'), { force: true }) }
})

// The terminal printed text written for an agent: "as the person chooses",
// "show the person the change below", getScan, quoteAlways, cancelScan, "as
// given through this connector" (Varsha's test, 30 November 2026: F10, R2,
// R4, P1, C3, C4, C7, X1). These are the server's own sentences (sekura-www
// src/connector); none may reach a person with an agent's words in it.
const SERVER_SAYS = [
  'Nothing is charged. This is the account\'s free first scan: no card is needed and nothing is charged. The free first scan of varsha311002/navidrome has started and is queued (scan id f89f). getScan with that id reports progress, and the report is emailed to v@example.test when it finishes. The authorization was recorded in this account\'s name, as given through this connector.\n\nhttps://dev.sekura.ai/app/scans/ss-f89f',
  'Charged $10 to Visa ending 4242 for a one-time scan. The one-time scan of varsha311002/linkwarden has started and is queued (scan id 5151). getScan with that id reports progress, and the report is emailed to v@example.test when it finishes. The authorization was recorded in this account\'s name, as given through this connector.',
  'Charged $10 to Visa ending 4242 for Weekly on varsha311002/pangolin, then $10 a month. The first scan has started (scan id 77); getScan with that id reports progress. After that it runs every Monday at 09:00; the next scheduled scan is Monday 7 December 2026 at 09:00. The report of each scan is emailed to v@example.test. The authorization was recorded in this account\'s name, as given through this connector.',
  'Before Sekura moves Varsha311002/maxun to More frequently, show the person the change below and ask whether they agree. Nothing has been changed or charged.\n\nRepository: Varsha311002/maxun\nPlan now: Weekly, $10 a month.\nNew plan: More frequently, $25 a month.\nSchedule: every second day at 10:00 (America/New_York time).\nCharged today: $15, the difference between the two monthly prices, to the card on this plan\'s subscription. Then $25 a month from 30 December 2026, the same renewal date as now.\n\nIf the person agrees, call changePlan with planId "p", tier "pro". That call changes the plan and charges about $14.99.',
  'Before Sekura changes when Varsha311002/pangolin is scanned, show the person the change below and ask whether they agree. Nothing has been changed or charged.\n\nRepository: Varsha311002/pangolin\nSchedule now: every Monday at 09:00.\nNew schedule: every Friday at 11:00.\nNothing is charged and nothing else changes; the answer to updateSchedule states when the next scan runs.',
  'Cancelling ends the monthly plan for Varsha311002/maxun. Show the person what that means and ask whether they agree. Nothing has been cancelled.\n\nPlan: Weekly for Varsha311002/maxun, scanned every Wednesday at 10:00, $10 a month.\nWhat stops: scheduled scans continue until 30 December 2026, the end of the period already paid for, and stop after that; there is no charge after it.\nA scan of it is running now (scan id 9a); cancelling the plan does not stop that scan. cancelScan stops it while its five-minute window is open.',
  'Cancelling stops the scan of o/r (scan id 9a). Show the person what that means and ask whether they agree. Nothing has been cancelled.',
  'Before Sekura scans Varsha311002/listmonk, the person must read and agree to the authorization below. Show it to them as it stands, with the price and how it is paid, and ask whether they agree. Nothing has been started or charged.\n\nRepository: Varsha311002/listmonk\nPrice: $10 (one-time scan).\nHow it can be paid, as the person chooses (a card is never shown beyond its last four digits):\n- Visa •••• •••• •••• 4242 (the default card): charged in place, no browser; confirm with payment: { savedCard: { card: "pm_1" } }\n- Pay with a Checkout link: leave payment out; the answer is 402 with a Stripe Checkout link to open in the person\'s browser\n- Change payment method: open https://dev.sekura.ai/app/payment-methods in the person\'s browser to add or change a card; nothing is started or charged, and the quote is asked for again afterwards',
  'That schedule cannot be used: a weekday is required. Nothing was changed or charged; correct the schedule and call quoteAlways again.',
  'The free first scan on this account has been used, so this scan is a paid one-time scan. Nothing was started or charged. Call quoteScan to show the person the price and how it would be paid, and confirm with startScan only once they agree.',
  'The free first scan is started on sekura.ai by the person, at https://dev.sekura.ai/app/start, not through a connected tool. Through this connection a scan is a one-time scan: call quoteScan to show the person the price, and confirm with startScan only once they agree. Nothing was started or charged.',
  'The card chosen is not saved on this account, so nothing was charged. Call quoteScan again to show the person the cards on file, and confirm with startScan only once they pick one.',
  'Call quoteAlways with the same arguments, show the person its answer, and call startAlways with the arguments and quoteId it names only once they agree. Nothing was started, changed or charged.',
  'Varsha311002/x is being scanned now (scan id 1); a second scan of the same repository cannot start until this one finishes. getScan with that id reports progress. Nothing was started or charged.',
  'The report for o/r is at https://dev.sekura.ai/r/1. It opens in the person\'s browser while they are signed in to Sekura, and is kept until 1 December 2026; the emailed copy is theirs to keep after that.',
  'Varsha311002/x is already on this account\'s dashboard with a one-time scan; confirming scans it once more, under a new authorization recorded in the person\'s name through this connector.',
  'Checkout is open: the scan of o/r starts when payment completes. Nothing is charged until the person pays on that page, and if they close it unpaid the repository goes back to how it was. The authorization was recorded in this account\'s name, as given through this connector.',
]

test('nothing printed to a person carries an agent\'s words: "the person", "connector" or a tool name', async () => {
  const { quoteLines, personText, AGENT_WORDS } = await import('../dist/commands/shared.js')
  const { TOOL_NAMES } = await import('./tools.mjs')
  const agent = new RegExp(`\\bthe person\\b|connector|\\b(?:${TOOL_NAMES.join('|')})\\b`, 'i')
  for (const name of TOOL_NAMES) assert.match(name, AGENT_WORDS, `${name} is known as a tool name`)
  for (const text of SERVER_SAYS) {
    for (const line of [...quoteLines(text, 'Varsha311002/navidrome'), ...personText(text).split('\n')]) assert.doesNotMatch(line, agent, line)
  }
  // The CLI's own lines, as compiled: no say() or Exit names a tool or the
  // person in the third person.
  const dist = new URL('../dist/', import.meta.url)
  for (const f of readdirSync(dist, { recursive: true }).filter((x) => String(x).endsWith('.js'))) {
    const src = readFileSync(new URL(String(f), dist), 'utf8')
    for (const m of src.matchAll(/\b(?:say|new Exit)\((?:[^()`'"]|`[^`]*`|'[^']*'|"[^"]*")*\)/g)) assert.doesNotMatch(m[0], agent, `${f}: ${m[0]}`)
  }
})

test('the quote reads plainly: one payment line, no stray full stop, names as typed, nothing said twice', async () => {
  const { quoteLines, personText } = await import('../dist/commands/shared.js')
  const quote = quoteLines(SERVER_SAYS[7], 'Varsha311002/listmonk')
  assert.ok(quote.includes('Price        $10 (one-time scan)'), quote.join('\n'))
  assert.ok(quote.includes('Payment      Visa •••• •••• •••• 4242 (default) or a Stripe Checkout page'), quote.join('\n'))
  assert.doesNotMatch(quote.join('\n'), /Change payment method|payment-methods/, 'the chooser offers no third option, so neither does the quote')
  const change = quoteLines(SERVER_SAYS[3], 'Varsha311002/maxun')
  assert.equal(change[0], 'Sekura would move Varsha311002/maxun to More frequently. Here is the change.')
  assert.ok(change.includes('Plan now        Weekly, $10 a month'), change.join('\n'))
  assert.ok(change.includes('New plan        More frequently, $25 a month'), change.join('\n'))
  const started = personText(SERVER_SAYS[0], 'Varsha311002/navidrome')
  assert.match(started, /^Your first scan is free: nothing is charged\. The free first scan of Varsha311002\/navidrome has started and is queued \(scan id f89f\)\. The report is emailed to v@example\.test when it finishes\. Your authorization is recorded on your account\./)
  assert.equal(started.match(/nothing is charged/gi).length, 1)
  assert.match(personText(SERVER_SAYS[5]), /To stop it inside its five-minute cancel window: npx sekura@latest scan cancel 9a$/m)
  assert.equal(personText(SERVER_SAYS[8]), 'That schedule cannot be used: a weekday is required. Nothing was changed or charged; choose another schedule.')
})

// Weekly on demand was offered and then refused: "a weekday is required"
// (Varsha's test, P4). A server without the fix is production, so the CLI
// always sends a weekday with it.
test('an on-demand Weekly schedule carries a weekday; a time zone is checked', async () => {
  const { scheduleFromFlags, validZone } = await import('../dist/commands/plans.js')
  const weekly = scheduleFromFlags('always', { onDemand: true, tz: 'Europe/London' })
  assert.equal(weekly.onDemand, true)
  assert.equal(weekly.kind, 'weekly')
  assert.equal(typeof weekly.weekday, 'number')
  assert.equal(scheduleFromFlags('pro', { onDemand: true, tz: 'UTC' }).weekday, undefined)
  assert.equal(validZone('America/New_York'), true)
  assert.equal(validZone('Mars/Olympus'), false)
  assert.throws(() => scheduleFromFlags('always', { weekday: 'mon', tz: 'Mars/Olympus' }), /--tz takes a time zone/)
})

// Commands printed while talking to dev.sekura.ai ran against production
// when copied (Varsha's test, R1, R3).
test('every printed command names the server when it is not production', async () => {
  const { withEndpoint, setCommandOrigin, wrapLine } = await import('../dist/ui.js')
  setCommandOrigin('https://dev.sekura.ai')
  try {
    assert.equal(withEndpoint('  Or from this terminal: npx sekura@latest scan o/r'), '  Or from this terminal: npx sekura@latest --endpoint https://dev.sekura.ai scan o/r')
    assert.equal(withEndpoint('npx sekura@latest --endpoint https://dev.sekura.ai login'), 'npx sekura@latest --endpoint https://dev.sekura.ai login', 'never twice')
    assert.equal(withEndpoint('Run `npx sekura@latest`.'), 'Run `npx sekura@latest --endpoint https://dev.sekura.ai`.')
  } finally { setCommandOrigin(null) }
  assert.equal(withEndpoint('npx sekura@latest scan o/r'), 'npx sekura@latest scan o/r', 'production needs no flag')
  // A URL is never broken, and keeps a line of its own at the indent.
  const url = `https://checkout.stripe.com/c/pay/${'x'.repeat(120)}`
  const lines = wrapLine(`  · Open it to pay: ${url} and come back here`, 60)
  assert.ok(lines.includes(`    ${url}`), lines.join('\n'))
})

test('a name for two tools takes a plural verb', async () => {
  const { plural } = await import('../dist/commands/login.js')
  assert.equal(plural('Devin Desktop and the Devin CLI'), true)
  assert.equal(plural('OpenAI Codex'), false)
})
