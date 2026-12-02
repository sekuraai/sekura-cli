// The skill against the server's real tool list: every tool it names exists,
// every tool is named, the pairs are written as pairs, nothing offers a free
// scan, and nothing names a retired plan or price. The last test asks a live
// server (SEKURA_TOOLS_LIST_URL, with a read write key in SEKURA_API_KEY) and
// is skipped without one, so a tool renamed on the server fails here rather
// than in a user's first scan.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { TOOL_NAMES, QUOTE_CONFIRM, PREVIEW_ACT } from './tools.mjs'

const SKILL = readFileSync(new URL('../skills/sekura/SKILL.md', import.meta.url), 'utf8')
const README = readFileSync(new URL('../README.md', import.meta.url), 'utf8')

// A tool name is a camelCase word starting with one of the server's verbs;
// none of the argument names (disclosureVersion, amountCents, savedCard,
// confirmArguments, scanId, planId) does.
const NAMED = /\b(?:get|list|quote|start|preview|cancel|update|change|run)[A-Z][A-Za-z]*\b/g

test('there are twenty-two tools, each listed once', () => {
  assert.equal(TOOL_NAMES.length, 22)
  assert.equal(new Set(TOOL_NAMES).size, 22)
})

test('every tool the skill names is one the server has, and it names all twenty-two', () => {
  const named = new Set(SKILL.match(NAMED).filter((n) => n !== 'quoteId'))
  const unknown = [...named].filter((n) => !TOOL_NAMES.includes(n))
  const missing = TOOL_NAMES.filter((n) => !named.has(n))
  assert.deepEqual(unknown, [], `the skill names tools the server does not have: ${unknown.join(', ')}`)
  assert.deepEqual(missing, [], `the skill leaves out: ${missing.join(', ')}`)
})

test('the skill writes each quote and preview with its confirm', () => {
  for (const [a, b] of [...QUOTE_CONFIRM, ...PREVIEW_ACT]) assert.ok(SKILL.includes(`\`${a}\` → \`${b}\``), `${a} → ${b}`)
})

test('/sekura scan and monthly quote first; cancel previews', () => {
  assert.match(SKILL, /`scan <owner\/repo>`: `quoteScan`/)
  assert.match(SKILL, /`monthly <owner\/repo>` \(or `always <owner\/repo>`, its older name\):\s+`quoteAlways`/)
  assert.match(SKILL, /`cancel <scan>`: `previewCancelScan`/)
  assert.match(SKILL, /`previewCancelPlan` with that repository/)
  assert.match(SKILL, /`schedule <owner\/repo>`: `quoteSchedule`/)
})

test('startScan is told to carry the disclosureVersion and amountCents the quote returned', () => {
  assert.match(SKILL, /`disclosureVersion` and `amountCents`/)
  assert.match(SKILL, /`confirmArguments`/)
  assert.doesNotMatch(SKILL, /call the same tool again/, 'the old one-tool preview contract is gone')
})

test('the first scan is quoted like any scan and paid on Checkout with the code, and after it only monthly plans are sold', () => {
  // Sudhir, 30 November 2026: "we changed the pricing to be subscription after the first scan".
  assert.ok(SKILL.includes('After the first scan, a repository is scanned on a monthly plan; Sekura sells no one-time scan.'))
  // Sudhir, 30 November 2026: the first scan can be started from the coding tool too; the person types NPMSCAN on Stripe's page.
  assert.ok(SKILL.includes('A new account\'s first scan is quoted with `quoteScan` like any scan: $10 on a Stripe Checkout page, free with the code NPMSCAN, which the user types there themselves.'))
  assert.match(SKILL, /never offer a saved card for it/)
  assert.doesNotMatch(SKILL, /a one-time scan \(\$10\)/, 'no paid one-time scan is offered')
  const rest = SKILL
  for (const [name, text] of [['SKILL.md', rest], ['README.md', README]]) {
    for (const line of text.split('\n')) {
      if (/free (first )?scan/i.test(line)) assert.match(line, /terminal/, `${name}: ${line}`)
    }
  }
  assert.doesNotMatch(SKILL, /free (first )?scan[^.]*\b(startScan|quoteScan)\b/i)
})

test('an agent starts something through the CLI only by --quote then --confirm', () => {
  assert.match(SKILL, /Run the command with `--quote`/)
  assert.match(SKILL, /run the same command with `--confirm <quoteId>`/)
  assert.match(SKILL, /Never pass `--yes` to a command that starts, changes or cancels anything/)
  assert.match(SKILL, /never accept the Terms for the user/)
})

test('setup steps are sent to the terminal, not to a web page', () => {
  for (const command of ['npx sekura@latest terms', 'npx sekura@latest repos --add', 'npx sekura@latest billing --open', 'npx sekura@latest doctor']) assert.ok(SKILL.includes(command), command)
  assert.doesNotMatch(SKILL, /sekura\.ai\/app\b/)
})

// The plans were renamed on 26 November 2026 (Weekly $10 a month, More
// frequently $25 a month, a one-time scan $10). Until 27 November 2026 the
// skill, the README and the pay command still named "Sekura Always" and
// "Sekura Once" and charged "$199" in their examples, and nothing failed. The
// tier ids ('always', 'pro', 'once') and the tool names (quoteAlways) are the
// server's contract and stay, so this matches names and prices, not ids, and
// is case-sensitive: "Sign in to Sekura once you have reviewed the plan" in
// init is not the retired plan. A `daily` in backticks is the schedule kind
// the skill passes for More frequently, not a word shown to the user.
const RETIRED = /Sekura Always|Sekura Once|Scan Once|ScanPlus|ScanPro|LiveScan|MasterScan|Always plan|\$9\.99|\$20(?![0-9])|\$199|\$200|\$300|\$1,500|[Ff]ree trial|\b[Dd]aily\b(?![`'])/

test('nothing the CLI ships names a retired plan or price', () => {
  const dist = new URL('../dist/', import.meta.url)
  const shipped = readdirSync(dist, { recursive: true }).filter((f) => String(f).endsWith('.js'))
    .map((f) => [`dist/${f}`, readFileSync(new URL(String(f), dist), 'utf8')])
  assert.ok(shipped.length > 5)
  for (const [name, text] of [['SKILL.md', SKILL], ['README.md', README], ...shipped]) assert.doesNotMatch(text, RETIRED, name)
})

const URL_ = process.env.SEKURA_TOOLS_LIST_URL?.trim()
const KEY = process.env.SEKURA_API_KEY?.trim()
const skip = !URL_ ? 'set SEKURA_TOOLS_LIST_URL (e.g. https://dev.sekura.ai/mcp) and SEKURA_API_KEY to compare with a live server'
  : !KEY ? 'SEKURA_TOOLS_LIST_URL is set but SEKURA_API_KEY is not; tools/list needs a read write key'
  : false

test('the live server lists exactly these twenty tools', { skip }, async () => {
  const r = await fetch(URL_, {
    method: 'POST',
    headers: { authorization: `Bearer ${KEY}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    signal: AbortSignal.timeout(30_000),
  })
  assert.equal(r.status, 200, `${URL_} answered ${r.status}`)
  const body = await r.json()
  const names = (body.result?.tools ?? []).map((t) => t.name).sort()
  // The server lists only the tools the key's scopes open (J-5); a read-only
  // key would show eight and fail here for the wrong reason.
  assert.deepEqual(names, [...TOOL_NAMES].sort(), 'the server\'s tools/list (use a key with read and write)')
})

// /sekura change moved airbyte to Weekly without asking which plan (Varsha's
// test, 30 November 2026, C5).
test('change asks which plan and the schedule, and sends a same-plan change to the schedule tools', () => {
  assert.match(SKILL, /Never assume the direction from the plan it is on/)
  assert.match(SKILL, /first ask which plan they want, Weekly or More frequently, then ask\s+the schedule/)
  assert.match(SKILL, /it is a schedule change only: `quoteSchedule`, then the two-step\s+rule \(`updateSchedule`\), never `quotePlanChange`/)
})

// Varsha's 0.5.20 test, 1 December 2026: Claude Code offered
// America/Los_Angeles on a New York machine, and passed on "once_not_sold"
// and a plan_… id to the person (bug 21).
test('the time zone is asked, the computer\'s own offered first, and a refusal is relayed without its code or ids', () => {
  assert.ok(SKILL.includes("Always ask the time zone, and offer the computer's own first (run `date +%Z` or read the system's zone); never assume one, such as America/Los_Angeles."))
  assert.ok(SKILL.includes('A refusal (`ok: false` with a `code`) is an expected answer, not a failure: relay its words as they are, and never show the person its code (such as `once_not_sold`) or an internal id (such as a `plan_…` id).'))
  const tell = SKILL.split('## What to tell the user')[1]
  assert.ok(tell && tell.includes('A refusal (`ok: false`'), 'under What to tell the user')
})
