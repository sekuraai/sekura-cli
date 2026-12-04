
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { Command } from 'commander'
import { CLI_API, ToolError, bareScanId, cliApi, cliFetch, isMissingRoute, isToolError, tools, type Findings, type Json, type ReportLink, type ScanDetail } from '../api.js'
import { EXIT, Exit, exitCodeFor, messageFor } from '../exit.js'
import { exitCodeOfStart, scanFinished, watchScan, type ConfirmFlags, type StartOutcome } from '../flow.js'
import { openableLink, scanLink } from '../payment.js'
import { currentGithubRepo } from '../repo.js'
import { defaultRepository } from '../state.js'
import { ask, c, cross, dot, interactive, say, tick } from '../ui.js'

export const DOCTOR_HINT = 'Run npx sekura@latest doctor to see what is left to set up.'

export type QuoteOptions = ConfirmFlags & { browser?: boolean }

export function withQuoteOptions(cmd: Command): Command {
  return cmd
    .option('--quote', 'print the quote, save it here and start nothing')
    .option('--confirm <quoteId>', 'start exactly the quote that --quote printed')
    .option('--yes', 'do not ask; needs --max-price for anything paid or authorized')
    .option('--max-price <usd>', 'with --yes or --confirm, the most this may cost in US dollars')
    .option('--card <card>', 'the saved card to charge: default, its last four digits, or its pm_ id')
    .option('--json', 'print data as JSON on stdout')
    .option('--no-browser', 'print links instead of opening them')
}

export function merged<T extends Record<string, unknown>>(cmd: Command): T {
  const out: Record<string, unknown> = { ...(cmd.parent?.opts() ?? {}) }
  for (const [k, v] of Object.entries(cmd.opts())) if (v !== undefined) out[k] = v
  return out as T
}

/**
 * Every refusal from Sekura, as the person at the terminal reads it. A
 * refusal was printed as the server wrote it, for an agent: "updateSchedule
 * changes when it runs; cancelPlan ends it" reached the terminal, and the
 * reader was given no command to run (Varsha's 0.5.20 test, 1 December 2026,
 * bugs 13 to 15). The repository is the command's own, for a refusal whose
 * data does not name one.
 */
export async function ready<T>(fn: () => Promise<T>, ctx: { repository?: string } = {}): Promise<T> {
  try { return await fn() } catch (e) {
    if (e instanceof ToolError) {
      const code = exitCodeFor(e)
      throw new Exit(code, `${refusalText(e, ctx.repository)}${code === EXIT.accountNotReady ? `\n  ${DOCTOR_HINT}` : ''}`, { code: e.code, ...e.data })
    }
    throw e
  }
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)

/** What to run about a monthly plan that is already there. */
export const alreadyHints = (repo: string): string =>
  `To change when it runs: npx sekura@latest plan schedule ${repo}. To end it: npx sekura@latest plan cancel ${repo}`

/**
 * The terminal commands for a refusal, by its code. The server's sentence
 * says what happened, to "you", with no tool names; the commands are the
 * CLI's to add, because only the CLI knows it is in a terminal. Each line
 * goes through say(), which adds --endpoint off production.
 */
export function refusalHints(e: ToolError, repository?: string): string[] {
  const repo = str(e.data.repository) ?? repository ?? 'owner/repo'
  switch (e.code) {
    // A one-time scan after the first: Sekura sells only monthly plans then.
    case 'once_not_sold': return [`Put it on a plan: npx sekura@latest plan start ${repo}`]
    case 'already_always': return [alreadyHints(repo)]
    // A payment is waiting. data.checkoutUrl is there while Stripe's page is
    // still open; only a Stripe or Sekura link is printed to be opened.
    case 'pending': {
      const planId = str(e.data.planId)
      const raw = str(e.data.checkoutUrl)
      const url = raw ? openableLink(raw)?.href ?? null : null
      return [
        ...(url ? [`To pay: open ${url}`] : []),
        ...(planId ? [`To wait for it: npx sekura@latest pay --plan ${planId}`, `To cancel it: npx sekura@latest pay --plan ${planId} --abandon`] : []),
      ]
    }
    default: return []
  }
}

/** A refusal's words for the person, then its commands. The words go
 *  through the same rewrites as a quote, as a safety net: a server that
 *  still writes for an agent ("the person", "connector", a tool name) has
 *  those sentences rewritten or left out. A hint the words already carry is
 *  not said twice. */
export function refusalText(e: unknown, repository?: string): string {
  const said = personText(messageFor(e), repository)
  if (!(e instanceof ToolError)) return said
  const fresh = refusalHints(e, repository).filter((h) => {
    const parts = h.match(/npx sekura@latest [^.]+?(?=\.\s|\.?$)|https?:\/\/\S+/g) ?? []
    return !parts.length || !parts.every((p) => said.includes(p))
  })
  return [said, ...fresh].filter(Boolean).join('\n  ')
}

const REPO = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/

export function resolveRepository(given: string | undefined, cwd: string = process.cwd()): string {
  if (given) {
    const name = given.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/$/, '')
    if (!REPO.test(name)) throw new Exit(EXIT.error, `${given} is not a GitHub repository name. Give it as owner/repo.`)
    return name
  }
  const saved = defaultRepository()
  if (saved) return saved
  const here = currentGithubRepo(cwd)
  if (here) return here
  throw new Exit(EXIT.error, 'No repository was named, none is saved as your default, and this folder has no GitHub remote. Give it as owner/repo, or run npx sekura@latest repos to see the ones Sekura can scan.')
}

const AGENT_LINE = /^If the person agrees, call |payment: \{ sharedPaymentToken|^nextStep:/
const CONFIRM_WITH = /; confirm with payment: \{ savedCard: (?:true|\{ card: "[^"]*" \}) \}/g
const CHECKOUT_HOW = /: leave payment out; the answer is 402 with a Stripe Checkout link to open in the person's browser/

/** The server's tool names. A person at a terminal cannot call any of them,
 *  so a sentence still naming one after the rewrites below is left out. */
export const TOOL_NAMES = [
  'getAccount', 'listRepositories', 'listScans', 'getScan', 'getScanFindings', 'getReportLink', 'getPlans', 'getBilling',
  'quoteScan', 'startScan', 'quoteAlways', 'startAlways', 'quoteSchedule', 'updateSchedule', 'quotePlanChange', 'changePlan',
  'quoteRunNow', 'runNow', 'previewCancelScan', 'cancelScan', 'previewCancelPlan', 'cancelPlan', 'quoteComparison', 'startComparison',
]

/** Words written for an agent, never for the person reading a terminal. */
export const AGENT_WORDS = new RegExp(`\\bthe person\\b|\\bconnector\\b|\\bconnected tool\\b|\\b(?:${TOOL_NAMES.join('|')})\\b`, 'i')

type Rewrite = [RegExp, string | ((...m: string[]) => string)]

// The server writes for an agent that shows its answer to a person ("the
// person must read ... Show it to them as it stands"). Printed as it is in a
// terminal, it talks about the reader in the third person, tells them to
// show themselves the price (29 November 2026), and names tools they cannot
// call: getScan, quoteAlways, cancelScan, "as given through this connector"
// (Varsha's test, 30 November 2026: F10, R2, R4, P1, C3, C4, C7, X1). These
// are the server's own sentences (sekura-www src/connector), turned into the
// reader's; a sentence none of them reaches that still speaks to an agent is
// left out rather than printed.
const PERSON_REWRITES: Rewrite[] = [
  [/, the person must read and agree to the authorization below\. Show it to them as it stands, with [^.]*?, and ask whether they agree\./g, ': read the authorization below, and agree only if it is right.'],
  // "Before Sekura moves o/r to More frequently, show the person the change
  // below and ask whether they agree." and its kin for a schedule, a run now.
  [/Before Sekura (\w+?)s (.+?), show the person (what it does|the change) below and ask whether they agree\./g,
    (_m, verb, what, kind) => `Sekura would ${verb} ${what}. Here is ${kind === 'the change' ? 'the change' : 'what it does'}.`],
  [/ ?Show the person what that means and ask whether they agree\./g, ''],
  [/This account's free[ ]first[ ]scan is still available(?:, on sekura\.ai only)?: the person starts it themselves (?:by running `[^`]+` in a terminal, or )?at (\S+?)\. It is not started through a connected tool, and confirming here buys a one-time scan at (\$[\d.,]+) instead\./g,
    (_m, url, price) => `Your first scan is still free, at ${url}. Agreeing here buys a one-time scan at ${price} instead.`],
  [/The free[ ]first[ ]scan is started on sekura\.ai by the person, at (\S+?), not through a connected tool\. Through this connection a scan is a one-time scan: call \w+ to show the person the price, and confirm with \w+ only once they agree\./g,
    (_m, url) => `Your first scan is free, and starts on the website, at ${url}. Here, a scan is a paid one-time scan.`],
  // The refusal for a stale wording tells an agent to re-quote and show the
  // person; in a terminal the person is the reader (29 November 2026).
  [/The authorization wording has changed since it was shown: the current version is \S+\. Nothing was started\. Call \w+ again to get the current text, show it to the person, and confirm with \w+ and disclosureVersion "[^"]+" only once they agree\.(?:\s+https?:\/\/\S+)?/g,
    'The authorization wording changed since you saw it. Nothing was started. Run the same command again to see the current wording.'],
  // "Nothing is charged" said twice in one breath (Varsha's test, F10).
  [/Nothing is charged\. This is the account's free[ ]first[ ]scan: no card is needed and nothing is charged\./g, 'Your first scan is free: nothing is charged.'],
  [/This is the account's free[ ]first[ ]scan: no card is needed and nothing is charged\./g, 'Your first scan is free: no card is needed and nothing is charged.'],
  [/;\s*getScan with that id reports progress\./g, '.'],
  [/\.\s*getScan with that id reports progress, and the report/g, '. The report'],
  [/\s*getScan with that id reports progress\./g, ''],
  [/The authorization was recorded in this account's name, as given through this connector\./g, 'Your authorization is recorded on your account.'],
  [/(?:under )?a new authorization recorded in the person's name through this connector/g, 'a new authorization in your name'],
  [/listScans shows it once it has started/g, 'npx sekura@latest scans shows it once it has started'],
  [/;\s*the answer to updateSchedule states when the next scan runs/g, ''],
  [/\(scan id ([\w-]+)\)([^()]*?)[.;] cancelScan stops it while its five-minute window is open\./g,
    (_m, id, rest) => `(scan id ${id})${rest}. To stop it inside its five-minute cancel window: npx sekura@latest scan cancel ${id}`],
  [/until the person pays on that page, and if they close it/g, 'until you pay on that page, and if you close it'],
  [/; correct the schedule and call \w+ again\./g, '; choose another schedule.'],
  [/; call \w+ again for how it would be paid now\./g, '; run the same command again to see how it would be paid now.'],
  [/,? or call \w+ again for how it would be paid now\./g, ', or run the same command again to see how it would be paid now.'],
  [/\b[Cc]all (\w+)(?: again)?(?: with the same arguments)?,? (?:to )?show the person [^.]*?only once they (?:agree|pick one)\./g, 'Run the same command again to see it.'],
  // After the first scan there is no one-time scan (Sudhir, 30 November 2026):
  // the server's refusal names the plan tool, the reader gets the command.
  [/To scan (\S+?), put it on a monthly plan: (.+?)\. Call \w+ with the repository and a schedule\./g,
    // The command itself is the once_not_sold hint, on a line of its own:
    // inside the sentence it ran on into "Nothing was started or charged."
    // (Varsha's 0.5.20 test, 1 December 2026).
    (_m, repo, plans) => `To scan ${repo}, put it on a monthly plan: ${plans}.`],
  [/this is the account's first scan\./g, 'this is your first scan.'],
  [/in the person's browser/g, 'in your browser'],
  [/the person's name/g, 'your name'],
  [/as the person chooses/g, 'as you choose'],
]

/** One sentence at a time, for the last check: a period that ends a sentence
 *  is followed by a space and a capital; one inside a URL or "e.g." is not. */
const sentences = (line: string): string[] => line.split(SENTENCE_BREAK)

/** A sentence may also open with a tool name, in lower case: "… on this
 *  account. updateSchedule changes when it runs" was one sentence to the
 *  split above, and the repository's half was left out with the tool's
 *  (Varsha's 0.5.20 test, 1 December 2026, bug 13). */
const SENTENCE_BREAK = new RegExp(`(?<=[.!?])\\s+(?=[A-Z]|(?:${TOOL_NAMES.join('|')})\\b)`)

/** The repository as the person typed it, where the server answered with its
 *  lower-cased canonical name ("varsha311002/navidrome", Varsha's test, F10). */
export function namedAs(text: string, repo?: string): string {
  if (!repo || !repo.includes('/')) return text
  const esc = repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return text.replace(new RegExp(`(?<![\\w./-])${esc}(?![\\w-]|\\.[\\w])`, 'gi'), repo)
}

/** "How it can be paid, as the person chooses …" and its list of options,
 *  each with the value an agent sends, became one plain line. The chooser
 *  below the quote asks how to pay; "Change payment method" is not one of
 *  its choices, so the line does not offer it (Varsha's test, R4). */
function paymentLine(items: string[]): string {
  const cards: string[] = []
  let checkout = false
  for (const raw of items) {
    const item = raw.replace(/^- /, '')
    if (/^Pay with a Checkout link\b/.test(item)) { checkout = true; continue }
    if (/^(Change payment method|A Shared Payment Token)\b/.test(item)) continue
    const card = /^(.+?)(?: \((?:the )?default card\))?: charged in place/.exec(item)
    if (card) cards.push(`${card[1]}${/default card\)/.test(item) ? ' (default)' : ''}`)
  }
  const ways = [...cards, ...(checkout ? [cards.length ? 'a Stripe Checkout page' : 'a Stripe Checkout page in your browser'] : [])]
  return `Payment: ${ways.length > 1 ? `${ways.slice(0, -1).join(', ')} or ${ways[ways.length - 1]}` : ways[0] ?? 'as Sekura names it'}`
}

export function personText(text: string, repo?: string): string {
  const out: string[] = []
  const lines = text.split('\n')
  let inAuth = false
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]
    // The authorization is the hashed text the person agrees to: never
    // rewritten, never shortened.
    if (/^Authorization wording, version .+:$/.test(raw)) { inAuth = true; out.push(raw); continue }
    if (inAuth && !AGENT_LINE.test(raw)) { out.push(raw); continue }
    inAuth = false
    if (AGENT_LINE.test(raw.replace(/^- /, ''))) continue
    if (/^How it can be paid\b.*:$/.test(raw)) {
      const items: string[] = []
      while (i + 1 < lines.length && lines[i + 1].startsWith('- ')) items.push(lines[++i])
      out.push(paymentLine(items))
      continue
    }
    let line = raw.replace(CONFIRM_WITH, '').replace(CHECKOUT_HOW, ': a Stripe Checkout page in your browser')
    for (const [re, to] of PERSON_REWRITES) line = line.replace(re, to as string)
    // Anything still written for an agent is left out, a sentence at a time.
    if (AGENT_WORDS.test(line)) line = sentences(line).filter((x) => !AGENT_WORDS.test(x)).join(' ')
    out.push(namedAs(line, repo))
  }
  while (out.length && !out[out.length - 1].trim()) out.pop()
  return out.join('\n')
}

/**
 * A quote laid out for a terminal (Sudhir, 29 November 2026: tidy the quote
 * as it prints). The server sends one block for an agent: facts as
 * "Label: value", then the authorization in its hashed form, with marker lines
 * ("-- you warrant --") and a version line. Printed as sent, it read as raw
 * text. Here the facts become aligned label columns, the authorization a
 * titled section with its clauses indented under two headings, and the
 * version a dim line at the end. The words are the server's, unchanged: the
 * text the person agrees to is the text that was hashed. Anything this does
 * not recognise is printed as it came.
 */
export function quoteLines(text: string, repo?: string, opts: { freeShown?: boolean } = {}): string[] {
  const out: string[] = []
  let version: string | null = null
  let inAuth = false
  let titleNext = false
  const facts: [string, string][] = []
  const held: string[] = []
  const flushFacts = () => {
    if (!facts.length) return
    const w = Math.max(...facts.map(([k]) => k.length))
    for (const [k, v] of facts) out.push(`${c.dim(k.padEnd(w))}   ${v}`)
    facts.length = 0
    if (held.length) { out.push('', ...held); held.length = 0 }
  }
  for (const raw of personText(text, repo).split('\n')) {
    const line = raw.trimEnd()
    const wording = /^Authorization wording, version (.+?):$/.exec(line)
    if (wording) { flushFacts(); version = wording[1]; inAuth = true; continue }
    if (inAuth) {
      if (/^(single_scan|continuous):\S+$/.test(line)) { titleNext = true; continue }
      if (titleNext && line) { titleNext = false; out.push(c.bold(line)); continue }
      if (line === '-- you warrant --') { out.push('', c.bold('You confirm')); continue }
      if (/^-- sekura commits/.test(line)) { out.push('', c.bold('Sekura commits')); continue }
      if (line === '-- affirmation --') { out.push(''); continue }
      if (/^([a-z]\)|\d+\.) /.test(line)) { out.push(`  ${line}`); continue }
      if (!line && out[out.length - 1] === '') continue
      out.push(line)
      continue
    }
    const fact = /^(Repository|Price|How it is paid|Payment|Schedule|Schedule now|New schedule|Plan|Plan now|New plan|What stops|Billing|Target|Live app|Test account|Card|Charged today|Then|Tests?): (.+)$/.exec(line)
    if (fact) {
      let value = fact[1] === 'Price' && /^nothing\. (?:This is the account's free[ ]first[ ]scan|Your first scan is free)/.test(fact[2]) ? 'Free, your first scan (no card needed)' : fact[2]
      // One sentence reads as a value, not a sentence: "$10 (one-time scan)",
      // not "$10 (one-time scan)." (Varsha's test, R2).
      if (/\.$/.test(value) && !/[.!?]\s/.test(value.slice(0, -1))) value = value.slice(0, -1)
      facts.push([fact[1], value])
      continue
    }
    // The promotion-code sentence comes between Price and Payment; printed
    // where it came, it split the table in two, and the second half lost the
    // first half's alignment (Varsha's test v5, 30 November 2026, F6). It
    // follows the table instead.
    // Already said above the question in the first-scan step (Sudhir, 4
    // December 2026), so not said twice.
    if (opts.freeShown && /^Free with the code /.test(line)) continue
    if (facts.length && /^Free with the code /.test(line)) { held.push(line); continue }
    const nothing = /^(.*?)\s*(Nothing has been (?:started|changed|cancelled)(?: or charged)?(?: yet)?\.)$/.exec(line)
    if (nothing && nothing[1]) { flushFacts(); out.push(nothing[1], c.dim(nothing[2])); continue }
    flushFacts()
    if (!line && out[out.length - 1] === '') continue
    out.push(line)
  }
  flushFacts()
  while (out.length && !out[out.length - 1]) out.pop()
  if (version) out.push('', c.dim(`Version ${version}`))
  return out
}

export function sayText(text: string, repo?: string, opts: { freeShown?: boolean } = {}): void {
  say()
  for (const l of quoteLines(text, repo, opts)) say(l ? `  ${l}` : '')
  say()
}

export const withoutConfirm = (args: Json): Json => {
  const { confirm: _dropped, ...rest } = args
  return rest
}

const cliOnly = (e: unknown): boolean => isMissingRoute(e) || isToolError(e, 'cli_sign_in_required')

export type Abandoned = 'abandoned' | 'paid' | 'not-pending' | 'unsupported' | 'failed'

export async function abandonPayment(key: string, planId: string): Promise<Abandoned> {
  try {
    const r = await cliApi<{ abandoned?: boolean }>(key, 'POST', '/payments/abandon', { planId })
    return r.abandoned ? 'abandoned' : 'not-pending'
  } catch (e) {
    if (cliOnly(e)) return 'unsupported'
    if (isToolError(e, 'paid')) return 'paid'
    return 'failed'
  }
}

export function sayAbandoned(result: Abandoned): void {
  if (result === 'abandoned') say(`${tick} The payment was cancelled. Nothing was charged, and you can ask again whenever you like.`)
  else if (result === 'paid') say(`${tick} That payment went through, so there was nothing to cancel.`)
  else if (result === 'not-pending') say(`${dot} Nothing was waiting on a payment, so nothing was changed.`)
  else if (result === 'unsupported') say(`${dot} This Sekura server cannot cancel a payment from here. The Checkout link stops working by itself after 24 hours.`)
  else say(`${cross} The payment could not be cancelled just now. The Checkout link stops working by itself after 24 hours.`)
}

export async function offerAbandon(key: string, planId: string | null): Promise<Abandoned | null> {
  if (!planId || !interactive()) return null
  const yes = await ask('Cancel this payment? Nothing is charged, and the Checkout link stops working.', { default: false, short: 'Cancel this payment?' })
  if (!yes) return null
  const result = await abandonPayment(key, planId)
  sayAbandoned(result)
  return result
}

export type Saved = { kind: 'saved'; path: string; bytes: number } | { kind: 'link'; link: string; expiresAt: string | null; requiresSignIn: boolean }

const REPORT_REFUSALS: Record<string, (scanId: string, data: Json) => string> = {
  email_not_verified: () => `Verify the email address on your Sekura account before reading a report. ${DOCTOR_HINT}`,
  not_found: (id) => `There is no scan ${id} on this account. npx sekura@latest scans lists yours.`,
  report_missing: (id) => `Scan ${id} has no report to download.`,
  no_report_yet: (id, d) => `Scan ${id} has no report yet${typeof d.status === 'string' ? `: it is ${d.status}` : ''}. To wait for it: npx sekura@latest scan show ${id} --watch`,
  report_expired: (id) => `The report for scan ${id} is no longer kept, so it cannot be downloaded.`,
}

/** What a watch that ended early says: the scan carries on, and the one
 *  command that saves its report once it is done. It said only "To look
 *  again: scan show --watch", and the report that the first-scan watch was
 *  to save was left behind (Varsha's 0.5.20 test, 1 December 2026, bug 6). */
export const stoppedWatching = (result: 'skipped' | 'timeout' | 'done', scanId: string): string =>
  `${result === 'skipped' ? 'Stopped watching' : 'Still running after the wait'}; the scan carries on. When it finishes, this saves the report: npx sekura@latest report ${bareScanId(scanId)}`

export const defaultReportPath = (scanId: string, cwd: string = process.cwd()): string =>
  resolve(cwd, `sekura-report-${scanId.replace(/[^A-Za-z0-9._-]/g, '_')}.html`)

export async function fetchReport(key: string, scanId: string, output?: string): Promise<Saved> {
  const path = `/scans/${encodeURIComponent(scanId)}/report`
  const r = await cliFetch(key, 'GET', path, undefined, { timeoutMs: 120_000 })
  if (r.ok) {
    const body = Buffer.from(await r.arrayBuffer())
    const to = output ? resolve(output) : defaultReportPath(scanId)
    writeFileSync(to, body)
    return { kind: 'saved', path: to, bytes: body.length }
  }
  const data = (await r.json().catch(() => null)) as Json | null
  const code = typeof data?.code === 'string' ? data.code : null
  const oldServer = r.status === 404 && !code
  if (!oldServer && code !== 'cli_sign_in_required') {
    if (r.status === 401) throw new Exit(EXIT.notSignedIn, 'Your Sekura key no longer works; run npx sekura@latest login.')
    const said = typeof data?.error === 'string' ? data.error : typeof data?.message === 'string' ? data.message : `Sekura answered HTTP ${r.status}`
    throw new ToolError({ op: `GET ${CLI_API}${path}`, status: r.status, code: code ?? 'refused', message: REPORT_REFUSALS[code ?? '']?.(scanId, data ?? {}) ?? said, data: data ?? {} })
  }
  const link: ReportLink = (await tools.getReportLink(key, { scanId })).data
  return { kind: 'link', link: link.link, expiresAt: link.expiresAt ?? null, requiresSignIn: !!link.requiresSignIn }
}

export function saySaved(s: Saved): void {
  if (s.kind === 'saved') say(`${tick} Report saved to ${s.path}`)
  else say(`${dot} This Sekura server does not hand the report to the CLI. Open it in a browser${s.requiresSignIn ? ' (it asks you to sign in)' : ''}: ${s.link}`)
}

const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info', 'informational', 'unrated']

export function severityWords(counts: Record<string, number>): string {
  const names = Object.keys(counts).sort((a, b) => {
    const [x, y] = [SEVERITY_ORDER.indexOf(a), SEVERITY_ORDER.indexOf(b)]
    return (x < 0 ? 99 : x) - (y < 0 ? 99 : y)
  })
  return names.filter((n) => counts[n] > 0).map((n) => `${counts[n]} ${n}`).join(', ')
}

export function sayFindings(f: Findings, shown = f.findings.length): void {
  if (!f.total) { say(`${tick} No findings.`); return }
  say(`${tick} ${f.total} ${f.total === 1 ? 'finding' : 'findings'}: ${severityWords(f.counts)}`)
  f.findings.slice(0, shown).forEach((x, i) => {
    say(`    ${i + 1}. [${x.severity}] ${x.title}${x.location ? ` — ${x.location}` : ''}`)
  })
  if (f.total > shown) say(`    … and ${f.total - shown} more: npx sekura@latest findings ${bareScanId(f.scanId)}`)
}

export function sayScan(d: ScanDetail): void {
  const s = d.scan
  const repo = s.target_owner && s.target_repo ? `${s.target_owner}/${s.target_repo}` : 'the repository'
  const count = typeof s.findings_count === 'number' ? `, ${s.findings_count} ${s.findings_count === 1 ? 'finding' : 'findings'}` : ''
  say(`${s.status === 'failed' ? cross : scanFinished(s.status) ? tick : dot} Scan ${bareScanId(s.id)} of ${repo}: ${s.status}${s.status === 'done' ? count : ''}`)
  say(`    ${d.link ?? scanLink(s.id)}`)
}

export type FollowOptions = { watch?: boolean; report?: boolean; output?: string; json?: boolean; timeoutMs?: number; intervalMs?: number }

export async function followScan(key: string, given: string, opts: FollowOptions = {}): Promise<void> {
  const scanId = bareScanId(given)
  const watching = opts.watch ?? (interactive() && !opts.json)
  if (!watching) {
    say(`${dot} To follow it: npx sekura@latest scan show ${scanId} --watch`)
    return
  }
  const w = await watchScan(key, scanId, {
    ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
    ...(opts.intervalMs ? { intervalMs: opts.intervalMs } : {}),
    // On a terminal the state changes in place on the spinner's line; a log
    // gets one line per state.
    onStatus: (status) => { if (!scanFinished(status) && !process.stderr.isTTY) say(`${dot} ${status}`) },
  })
  if (w.result !== 'done') {
    throw new Exit(EXIT.stoppedWaiting, stoppedWatching(w.result, scanId), { scanId, status: w.status })
  }
  if (w.detail) sayScan(w.detail)
  if (w.status !== 'done') throw new Exit(EXIT.error, `The scan ended as ${w.status}, so there is no report.`, { scanId, status: w.status })
  try { sayFindings((await tools.getScanFindings(key, { scanId, limit: 10 })).data, 10) } catch (e) {
    say(`${cross} The findings could not be read: ${messageFor(e)}`)
  }
  if (opts.report === false) return
  try { saySaved(await fetchReport(key, scanId, opts.output)) } catch (e) {
    say(`${cross} The report could not be saved: ${messageFor(e)}. Try npx sekura@latest report ${scanId}`)
  }
}

export async function afterStart(key: string, o: StartOutcome, opts: FollowOptions & { what: string; repository?: string }): Promise<void> {
  if (o.kind === 'started') {
    if (o.text) sayText(o.text, opts.repository)
    say(`${tick} ${opts.what} started.${o.scanId ? ` Scan id ${o.scanId}.` : ''}`)
    if (o.scanId) await followScan(key, o.scanId, opts)
    return
  }
  if (o.kind === 'paid-started') {
    say(`${tick} Payment received. ${opts.what} started: scan id ${o.scanId} (${o.scanStatus}).`)
    await followScan(key, o.scanId, opts)
    return
  }
  if (o.kind === 'paid') {
    say(`${tick} Payment received. The scan starts within a few minutes: npx sekura@latest scans`)
    return
  }
  if (o.kind === 'payment-cancelled') {
    throw new Exit(EXIT.declined, 'Checkout was closed without paying, so nothing was charged and nothing was started.', { planId: o.planId })
  }
  if (o.why === 'skipped') {
    // A cancelled payment is the end of it: the "stays valid for 24 hours"
    // line that followed contradicted "the Checkout link stops working" just
    // above it (Varsha's test, P4).
    const abandoned = await offerAbandon(key, o.planId)
    if (abandoned === 'abandoned') throw new Exit(EXIT.declined, '', { planId: o.planId })
    if (abandoned === 'paid') { say(`${dot} The scan starts within a few minutes: npx sekura@latest scans`); return }
  }
  throw new Exit(exitCodeOfStart(o) as typeof EXIT.stoppedWaiting, `No payment yet. The Checkout link stays valid for 24 hours, and the scan starts as soon as it is paid:\n    ${o.checkoutUrl}${o.planId ? `\n  To wait for it again: npx sekura@latest pay --plan ${o.planId}` : ''}`, { planId: o.planId, checkoutUrl: o.checkoutUrl })
}

/** The quote's "Free with the code …" sentence, as the person reads it. */
export function freeCodeLine(text: string, repo?: string): string | null {
  return personText(text, repo).split('\n').map((l) => l.trim()).find((l) => /^Free with the code /.test(l)) ?? null
}
