// `sekura init`, also what a bare `sekura` runs: detect, one question,
// review, sign in, apply, verify, then the rest of getting started (the
// Terms, the GitHub App, a repository) so none of it is left for the coding
// tool. The plan is shown and agreed before the browser opens, with a
// placeholder where the key will go, so nobody approves a sign-in before
// they have seen what will be written. Nothing is written before the review
// is agreed (unless --yes).

import { Command } from 'commander'
import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { DOCS, ENDPOINT, PENDING_KEY, TOOLS, carriesKey, home, link, serverNote, toolById, type Tool } from '../catalogue.js'
import { applyStep, buildPlan, describeStep, detectTools, planLine, stepPresent, tilde, type Scope } from '../plan.js'
import { verifyEndpoint } from '../verify.js'
import { openLink } from '../open.js'
import { credentialsPath, readKey, readToolKey, savedCredentials } from '../auth.js'
import { tools as sekura } from '../api.js'
import { EXIT, Exit, exitCodeFor, messageFor } from '../exit.js'
import { howToScan, nextSteps } from '../guide.js'
import { currentSession, signInFresh, toolKeyFor, toolKeyName, type Session } from '../session.js'
import { ensureRepository, ensureTerms, type TermsStep } from '../steps.js'
import { getTerms } from '../terms.js'
import { runScan } from './scan.js'
import { freeCodeLine, personText } from './shared.js'
import { select, checkbox, ask, banner, c, cross, dot, say, step, tick, warn, type Wait } from '../ui.js'

export type InitOptions = {
  yes?: boolean
  skill?: boolean
  scope?: Scope
  tools?: string
  dryRun?: boolean
  cwd?: string
  verify?: boolean
  /** false: no sign-in here; the tools sign in on their own. */
  login?: boolean
  /** Sign in with a code on another device instead of this browser. */
  device?: boolean
  /** How long the account steps wait on the browser. */
  wait?: Wait
  scan?: boolean
  browser?: boolean
  legacyLogin?: boolean
}

/** The home folder (or the top of the disk) is no project: project scope
 *  there would put AGENTS.md and .mcp.json in it for every tool to find. */
export function isProjectDir(cwd: string): boolean {
  const real = (p: string) => { try { return realpathSync(p) } catch { return resolve(p) } }
  const dir = real(cwd)
  return dir !== real(home()) && dir !== real(homedir()) && dirname(dir) !== dir
}

const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`)

/** The one question: everything init will do, in a sentence. */
/** What a finished step says: the tool and where, never the command line
 *  with its key. */
function doneLine(s: { kind: string; tool?: Tool; path?: string; target?: { kind: string; path?: string } }, where: string): string {
  if (s.kind === 'tool' && s.tool) return s.target?.path ? `${s.tool.name}  ${c.dim(tilde(s.target.path))}` : s.tool.name
  if (s.kind === 'skill') return `Skill  ${c.dim(tilde(where))}`
  return tilde(where)
}

/** The question and its details apart: the details go on a dim line above,
 *  so the question stays short enough not to wrap. */
export function summaryParts(o: { names: string[]; scope: Scope; skill: boolean; signIn: 'sign-in' | 'saved' | null }): { question: string; details: string } {
  const where = o.scope === 'user' ? 'Every project' : 'This project only'
  const sign = o.signIn === 'sign-in' ? ' · sign in with GitHub' : o.signIn === 'saved' ? ' · saved sign-in' : ''
  // More than three tools is too long a question for one line: fourteen named
  // in it wrapped back to the left edge (Varsha's test v5, F3). The names go
  // on the details line, which may wrap, and the question stays short.
  const many = o.names.length > 3
  const details = `${where} · ${o.skill ? 'with' : 'no'} skill${sign}`
  return many
    ? { question: `Connect these ${o.names.length} tools?`, details: `${o.names.join(', ')}\n  ${details}` }
    : { question: `Connect ${and(o.names)}?`, details }
}

export function summary(o: { names: string[]; scope: Scope; skill: boolean; signIn: 'sign-in' | 'saved' | null }): string {
  // The question first, the details after it in brackets, so it reads at a
  // glance (29 November 2026: "keep it crisp").
  const where = o.scope === 'user' ? 'every project' : 'this project only'
  const sign = o.signIn === 'sign-in' ? ', sign in with GitHub' : o.signIn === 'saved' ? ', saved sign-in' : ''
  return `Connect ${and(o.names)}? (${where}, ${o.skill ? 'with' : 'no'} skill${sign})`
}

export type InitResult = { written: number; byHand: number; failed: number; exit?: number }

export const toolFlags = (): string[] => TOOLS.map((t) => t.id.replace('tools-', ''))

export function unknownTools(names: string[]): string[] {
  return names.filter((n) => !toolById(`tools-${n.replace(/^tools-/, '')}`))
}

const shownKey = (session: Session | null, login: boolean, signingIn: boolean): string | undefined => {
  if (!login) return undefined
  if (session) return session.kind === 'cli' ? readToolKey() ?? PENDING_KEY : session.key
  if (signingIn) return PENDING_KEY
  const saved = readKey()
  if (!saved) return undefined
  const ownKey = !process.env.SEKURA_API_KEY?.trim() && savedCredentials()?.kind === 'cli'
  return ownKey ? readToolKey() ?? PENDING_KEY : saved
}

async function noScanYet(key: string): Promise<boolean> {
  try { return ((await sekura.listScans(key, { limit: 1 })).data.scans ?? []).length === 0 } catch { return false }
}

/**
 * Whether this key can start the account's first scan, which the server says
 * is free (freeScanAvailable). Only a key from
 * the GitHub-code sign-in carries the cli scope; a key from the older browser
 * sign-in is an ordinary connector key, and the server quotes it a paid $10
 * scan with the account's first scan still unused (29 November 2026: dev's GitHub-code
 * sign-in answered 404, the CLI fell back, and a person told "your first scan
 * is free" was shown $10). So when that scan is still unused but this key cannot
 * take it, the first-scan step sends the person to the website's first scan
 * and never shows a price. The words come from the server's own answer, so the
 * CLI still never calls a scan free on its own (guide.test.mjs).
 */
async function freeScanElsewhere(key: string): Promise<boolean> {
  try {
    const a = (await sekura.getAccount(key)).data
    return a.freeScanAvailable === true && a.freeScanDoor !== 'cli'
  } catch { return false }
}

async function firstScan(repo: string, opts: InitOptions, cwd: string, key: string): Promise<number | undefined> {
  step('First scan')
  if (await freeScanElsewhere(key)) {
    const url = link('/app/start')
    say(`  Your first scan is free. Start it on the website: ${url}`)
    if (await ask('Open it in your browser?', { default: true, short: 'Open it in your browser?' })) {
      const o = openLink(url, { browser: opts.browser })
      if (!o.opened) say(`  Open ${url} in your browser.`)
    }
    return undefined
  }
  // The code sentence comes first and the question names Stripe (Sudhir, 4
  // December 2026): "See the quote?" asked before the person knew the scan
  // was free, and the code was said only after the authorization. The quote
  // is fetched once, here; a refusal is left to runScan, which explains it.
  let quote: Awaited<ReturnType<typeof sekura.quoteScan>> | undefined
  try { quote = await sekura.quoteScan(key, { repository: repo }) } catch { quote = undefined }
  const free = quote ? freeCodeLine(quote.data.text, repo) : null
  // A blank line between the sentence and the question, easier to read (Sudhir, 4 December 2026).
  if (free) { say(`  ${free}`); say() }
  const go = await ask(
    free ? `Wanna go to Stripe to complete the checkout process to start the first scan of ${repo}?` : `See the quote for your first scan of ${repo}?`,
    { default: true, short: free ? 'Go to Stripe?' : 'See the quote?' },
  )
  if (!go) { say(`  No scan started. When you are ready: npx sekura@latest scan ${repo}`); return undefined }
  try {
    await runScan(repo, { browser: opts.browser, cwd, ...(quote ? { fetched: quote } : {}), freeShown: !!free })
    return undefined
  } catch (e) {
    if ((e as Error)?.name === 'ExitPromptError') throw e
    if (e instanceof Exit) {
      if (e.message) { say(); say(`  ${personText(e.message)}`) }
      if (e.code === EXIT.declined) { say(`  When you are ready: npx sekura@latest scan ${repo}`); return undefined }
      return e.code
    }
    say(`${cross} The scan could not be started: ${personText(messageFor(e))}`)
    return exitCodeFor(e)
  }
}

/** What the account steps after the review will still do. A returning
 *  person was promised the Terms, the GitHub App and a first scan they had
 *  long done (Varsha's test, R1). Without a session yet, all of it. */
async function stillToDo(session: Session | null, scan: boolean): Promise<string[]> {
  const first = 'your first scan (quoted before it starts)'
  if (!session?.account) return ['Terms', 'GitHub App', 'a repository', ...(scan ? [first] : [])]
  const a = session.account
  return [
    ...(a.termsAccepted !== true || a.termsUpdated === true ? ['Terms'] : []),
    ...(a.installations ? [] : ['GitHub App']),
    'a repository',
    ...(scan && a.freeScanAvailable !== false && await noScanYet(session.key) ? [first] : []),
  ]
}

export async function runInit(opts: InitOptions): Promise<InitResult> {
  const interactive = !opts.yes && !!process.stdin.isTTY && !!process.stderr.isTTY
  const unattended = !opts.yes && !interactive
  const cwd = opts.cwd ?? process.cwd()
  banner({ login: opts.login })
  const note = serverNote()
  if (note) say(`  ${c.dim(note)}`)

  // 1. Detect. Every detected tool, user scope, the skill and the sign-in
  // are the defaults; a flag answers its own question.
  const detected = detectTools(cwd)
  let chosen: string[]
  /** The tools step 1 named one by one; step 2 does not name them again. */
  const listed = new Set<string>()
  if (opts.tools) {
    const names = opts.tools.split(',').map((s) => s.trim()).filter(Boolean)
    const unknown = unknownTools(names)
    if (unknown.length || !names.length) {
      say(`  Unknown tool ${unknown.map((n) => `'${n}'`).join(', ') || "''"}. Use one or more of: ${toolFlags().join(', ')}`)
      say('  Nothing was changed.')
      return { written: 0, byHand: 0, failed: 1 }
    }
    chosen = names.map((s) => (s.startsWith('tools-') ? s : `tools-${s}`))
  } else {
    chosen = detected.map((t) => t.id)
    step('Detect tools')
    // The tools already connected, by name, and the rest in one line. All
    // thirteen were listed, twelve as "needs setup", and step 2 listed the
    // same names again above "Connect these 13 tools?" (Varsha's 0.5.20
    // test, 1 December 2026, W1 and W2).
    const others: string[] = []
    for (const t of detected) {
      let present: boolean | 'unknown' = false
      try { const st = buildPlan({ tools: [t.id], scope: 'user', skill: false, cwd }).steps[0]; present = st ? stepPresent(st) : false } catch { present = false }
      if (present === true) { say(`${tick} ${t.name}  ${c.dim('connected')}`); listed.add(t.id) } else others.push(t.name)
    }
    if (others.length) {
      const n = others.length
      say(`${warn} ${n}${listed.size ? ' other' : ''} ${n === 1 ? 'tool' : 'tools'} found; you choose ${n === 1 ? 'it' : 'them'} in the next step.`)
    }
    const missing = TOOLS.length - detected.length
    if (missing > 0) say(`  ${c.dim(`○ ${missing} more supported ${missing === 1 ? 'tool' : 'tools'}, not installed here`)}`)
  }
  let scope: Scope = opts.scope ?? 'user'
  const inProject = isProjectDir(cwd)
  if (scope === 'project' && !inProject) {
    say(`  ${cwd} is your home folder or the top of the disk, not a project: run sekura init --scope project inside the project, or use --scope user.`)
    say('  Nothing was changed.')
    return { written: 0, byHand: 0, failed: 1 }
  }
  let skill = opts.skill !== false && chosen.length > 0
  let login = opts.login !== false
  const hasKey = !!readKey()
  if (!chosen.length) {
    say(`${dot} No supported coding tool found on this machine.`)
    say(`  ${c.dim(`Using one? Name it: npx sekura@latest init --tools claude. Every tool: ${DOCS}`)}`)
    if (!login) return { written: 0, byHand: 0, failed: 0 }
    say('  You can still set up your Sekura account here.')
  }

  // 2. One question, with Edit for the four it stands for.
  if (interactive && chosen.length) {
    // "Where?" is always asked when it was not given (Varsha's test, F3: it
    // was left out outside a project folder, though the menu names it); there,
    // "This project only" is shown but cannot be picked.
    const open = { tools: !opts.tools, scope: !opts.scope, skill: opts.skill === undefined, login: opts.login === undefined }
    if (open.tools || open.scope || open.skill || open.login) {
      step('Choose tools')
      const names = chosen.map((id) => toolById(id)?.name ?? id)
      const parts = summaryParts({ names, scope, skill, signIn: login ? (hasKey ? 'saved' : 'sign-in') : null })
      // The names line only for tools step 1 did not name (W2).
      const namedAbove = chosen.every((id) => listed.has(id))
      const lines = parts.details.split('\n')
      for (const l of namedAbove && lines.length > 1 ? lines.slice(1) : lines) say(`  ${c.dim(l.trim())}`)
      const answer = await select<'yes' | 'edit' | 'no'>({
        message: parts.question,
        choices: [
          { name: 'Yes', value: 'yes' },
          { name: 'Let me choose', value: 'edit' },
          { name: 'No, change nothing', value: 'no' },
        ],
      })
      if (answer === 'no') { say('  Nothing was changed.'); return { written: 0, byHand: 0, failed: 0 } }
      if (answer === 'edit') {
        if (open.tools) {
          chosen = await checkbox({
            message: 'Which tools?',
            choices: detected.map((t) => ({ name: t.name, value: t.id, checked: chosen.includes(t.id) })),
            required: true,
          })
        }
        if (open.scope) {
          scope = await select<Scope>({
            message: 'Where?',
            choices: [
              { name: 'Every project (your user settings)', value: 'user' },
              { name: `This project only (${tilde(cwd)})`, value: 'project', disabled: inProject ? false : '(run it inside a project folder)' },
            ],
            default: scope,
          })
        }
        if (open.skill) skill = await ask('Install the skill? It teaches your agent to quote every scan first.', { default: true, short: 'Install the skill?' })
        if (open.login) {
          // No here leaves login false: the tools get no key and each signs in
          // on its own the first time it is used, and the Terms, GitHub App
          // and repository steps are left for later. "Use your saved
          // sign-in? Your tools use it too." said neither (W4).
          login = await ask(hasKey
            ? 'Give your coding tools this sign-in? (No: each tool signs in on its own, and the account steps here are skipped)'
            : 'Sign in to Sekura after the review? Your tools use the same sign-in.',
          { default: true, short: hasKey ? 'Give your coding tools this sign-in?' : 'Sign in to Sekura?' })
        }
      }
    }
  } else if (interactive && opts.login === undefined) {
    const go = await ask('Set up your Sekura account: sign in, Terms, GitHub App, first scan?', { default: true, short: 'Set up your account?' })
    if (!go) { say('  Nothing was changed.'); return { written: 0, byHand: 0, failed: 0 } }
  }

  // 3. A key already here is used as it is; a sign-in waits for the review.
  // A dry run never signs in.
  let session: Session | null = null
  if (login && hasKey && !opts.dryRun) { say(); session = await currentSession() }
  const willSignIn = login && !session && interactive && !(opts.dryRun && hasKey)
  const account = login && (!!session || willSignIn || (!!opts.dryRun && hasKey))
  if (!chosen.length && !account) {
    say('  There is no terminal to sign in from, so nothing was changed. Run npx sekura@latest in a terminal, or set SEKURA_API_KEY.')
    say()
    return { written: 0, byHand: 0, failed: 0 }
  }

  // 4. The plan, shown before anything happens, with a placeholder for the
  // key the sign-in will bring.
  const shown = buildPlan({ tools: chosen, scope, skill, cwd, key: shownKey(session, login, willSignIn) })
  step(opts.dryRun ? 'Review (dry run)' : 'Review')
  if (willSignIn) say(`${dot} Sign in with GitHub ${c.dim(`(key kept in ${tilde(credentialsPath())})`)}`)
  for (const s of shown.steps) say(`${dot} ${opts.dryRun ? describeStep(s, true) : planLine(s)}`)
  for (const s of shown.skipped) say(`${dot} ${s.tool.name}: ${c.dim(`skipped, ${s.why}`)}`)
  if (account) {
    const left = await stillToDo(session, opts.scan !== false)
    if (left.length) say(`${dot} Then: ${left.join(', ')}`)
  }
  say(`  ${c.dim('Nothing else is changed.')}`)
  say()
  if (opts.dryRun) return { written: 0, byHand: 0, failed: 0 }
  if (unattended) {
    say('  There is no terminal to ask in, so nothing was changed. Run the same command with --yes to apply this plan.')
    say()
    return { written: 0, byHand: 0, failed: 0 }
  }
  if (interactive && shown.steps.length && !(await ask('Apply?', { default: true, short: 'Apply?' }))) {
    say('  Nothing was changed.')
    return { written: 0, byHand: 0, failed: 0 }
  }

  // 5. Sign in, now that the plan is agreed, and put the key where the
  // placeholder was.
  if (willSignIn) {
    step('Sign in')
    session = await signInFresh({ legacy: opts.legacyLogin, device: opts.device, browser: opts.browser })
    if (!session) throw new Exit(EXIT.notSignedIn, 'The sign-in did not finish, so nothing was changed. Run npx sekura@latest again to retry, or npx sekura@latest init --no-login to connect your tools without a key.')
  }
  let toolKey: string | undefined
  if (session && scope === 'user' && chosen.length) {
    try {
      const made = await toolKeyFor(session)
      toolKey = made.key
      if (made.minted) say(`${tick} Key for your coding tools  ${c.dim(toolKeyName())}`)
    } catch (e) {
      if (session.kind === 'cli') throw new Exit(EXIT.error, `Could not make a key for your coding tools, so nothing was changed: ${messageFor(e)}`)
      toolKey = session.key
    }
  }
  const plan = buildPlan({ tools: chosen, scope, skill, cwd, key: toolKey })

  // 6. Apply, one step at a time, saying what each did.
  if (plan.steps.length) step('Connect tools')
  let written = 0, byHand = 0, failed = 0
  const signIns = new Map<string, string | null>()
  const connected: Tool[] = []
  for (const s of plan.steps) {
    const r = applyStep(s)
    switch (r.status) {
      case 'written': case 'ran': written++; say(`${tick} ${doneLine(s, r.where)}`); break
      case 'removed': case 'absent': break
      case 'unchanged': say(`${tick} ${doneLine(s, r.where)}  ${c.dim('already set up')}`); break
      case 'by-hand': byHand++; say(`${cross} ${r.where}: ${r.why}`); if (r.snippet) say(r.snippet.split('\n').map((l) => '      ' + l).join('\n')); break
      case 'failed': failed++; say(`${cross} ${r.where}: ${r.why}`); break
    }
    if (s.kind === 'tool' && (r.status === 'written' || r.status === 'ran' || r.status === 'unchanged')) {
      signIns.set(s.tool.name, carriesKey(s.target) ? null : s.tool.signIn)
      connected.push(s.tool)
    }
  }

  // 7. Verify the address.
  let reachable: boolean | null = null
  if (opts.verify !== false) {
    const v = await verifyEndpoint(ENDPOINT, undefined, session?.key)
    reachable = v.ok
    say(`${v.ok ? tick : cross} ${v.detail}`)
  }

  // 8. The account and a repository, with the key.
  let repo: string | null = null
  let exit: number | undefined
  if (session) {
    const flags = { interactive, browser: opts.browser, wait: opts.wait, cwd, soft: true }
    let terms: TermsStep | 'unknown' = 'unknown'
    step('Terms')
    try { terms = await ensureTerms(session, flags) } catch (e) {
      if ((e as Error)?.name === 'ExitPromptError') throw e
      say(`${dot} The Terms could not be checked just now: ${messageFor(e)}`)
    }
    // The heading stood alone with nothing under it for a returning person
    // (Varsha's test, R1).
    if (terms === 'current') {
      // Only a key from the GitHub-code sign-in reaches the CLI routes.
      const version = session.kind === 'cli' ? await getTerms(session.key).then((t) => t.version, () => null) : null
      say(`${tick} Terms already accepted${version ? ` ${c.dim(`(version ${version})`)}` : ''}`)
    }
    step('GitHub App and repository')
    try { repo = await ensureRepository(session, flags) } catch (e) {
      if ((e as Error)?.name === 'ExitPromptError') throw e
      say(`${cross} Could not list your repositories: ${messageFor(e)}`)
    }
    const unverified = session.account?.emailVerified === false
    if (unverified) say(`${dot} Your email address is not verified yet, and a scan cannot start before that: ${session.account?.links?.dashboard ?? link('/app')}`)
    const accountReady = (terms === 'current' || terms === 'accepted') && !unverified
    if (repo && accountReady && opts.scan !== false && interactive && await noScanYet(session.key)) exit = await firstScan(repo, opts, cwd, session.key)
  }

  // 9. What is left, per tool.
  step('Next steps')
  if (signIns.size) {
    const ready = [...signIns].filter(([, how]) => how === null).map(([name]) => name)
    const pending = [...signIns].filter(([, how]) => how !== null)
    const confirmed = !!session?.account || reachable === true
    if (ready.length) say(confirmed ? `${tick} Ready: ${ready.join(', ')}` : `${dot} Key given, not yet confirmed (Sekura did not answer): ${ready.join(', ')}`)
    if (pending.length) {
      say('  Sign in once per tool:')
      for (const [name, how] of pending) say(`${dot} ${name}: ${how}`)
    }
    say()
    nextSteps(connected)
    say()
  }
  if (signIns.size || session) { howToScan([...signIns.keys()], repo, session?.account); say() }
  if (!session && login && signIns.size) say('  To give your tools a key so they do not each ask you to sign in: run npx sekura@latest login')
  say(`  ${c.dim(`Docs and every other tool: ${DOCS}`)}`)
  say()
  return { written, byHand, failed, ...(exit ? { exit } : {}) }
}

/** A --no-x flag's value only when it was typed: commander fills in true
 *  otherwise, which would read as an answer to a question never asked. */
export function typedOnly<T extends Record<string, unknown>>(opts: T, cmd: Command, names: string[]): T {
  for (const n of names) if (cmd.getOptionValueSource(n) !== 'cli') delete opts[n]
  return opts
}

export const initCommand = new Command('init')
  .description('Set up Sekura from this terminal: connect your coding tools, sign in, accept the Terms, install the Sekura GitHub App, pick a repository and run a first scan. What a bare `sekura` runs.')
  .option('-y, --yes', 'apply without asking; every detected tool, user scope, with the skill, and the key in SEKURA_API_KEY or saved by sekura login. Never accepts the Terms and never starts a scan')
  .option('--no-skill', 'the MCP server only: no skill, no guidance block')
  .option('--scope <scope>', 'user (every project) or project (this directory)', (v) => { if (v !== 'user' && v !== 'project') throw new Error('--scope is user or project'); return v })
  .option('--tools <ids>', `only these, comma-separated: ${toolFlags().join(', ')}`)
  .option('--dry-run', 'show the plan and change nothing; never signs in')
  .option('--no-verify', 'do not check that the Sekura server answers')
  .option('--no-login', 'do not sign in here; each tool signs in on first use, and no account step runs')
  .option('--legacy-login', 'sign in on a Sekura page instead of with a GitHub code')
  .option('--device', 'with the Sekura-page sign-in: use a code on another device (the default over SSH and in containers)')
  .option('--no-scan', 'stop after the repository: do not offer a first scan')
  .option('--no-browser', 'print links instead of opening them')
  .action(async (opts: InitOptions, cmd: Command) => {
    const r = await runInit(typedOnly(opts, cmd, ['skill', 'login']))
    process.exitCode = r.failed ? EXIT.error : r.exit ?? EXIT.done
  })
