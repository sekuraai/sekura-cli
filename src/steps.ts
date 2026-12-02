import { readKey, readToolKey, redact } from './auth.js'
import { getAccount, getBilling, getPlans, isMissingRoute, isToolError, listRepositories, SignedOut, type Account, type Billing, type Plan, type Repositories, type Repository } from './api.js'
import { ENDPOINT, HOST, carriesKey, link } from './catalogue.js'
import { EXIT, Exit, SIGN_IN_HINT } from './exit.js'
import { GITHUB_APP_HOSTS, NOT_OPENED, SEKURA_HOSTS, openTrusted } from './open.js'
import { cardLines, planLines } from './payment.js'
import { buildPlan, detectTools, stepPresent, type Scope } from './plan.js'
import { currentGithubRepo } from './repo.js'
import { obtainSession, type Session, type SignInFlags } from './session.js'
import { defaultRepository, setDefaultRepository } from './state.js'
import { termsFlow, type TermsAccept } from './terms.js'
import { select, ask, cross, dot, say, tick, waitFor, type Wait } from './ui.js'

export type StepFlags = {
  interactive?: boolean
  browser?: boolean
  yes?: boolean
  json?: boolean
  cwd?: string
  wait?: Wait
  soft?: boolean
}

const isInteractive = (f: StepFlags): boolean => f.interactive ?? (!f.yes && !f.json && !!process.stdin.isTTY && !!process.stderr.isTTY)

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

export type ToolRow = { kind: 'tool' | 'skill' | 'guidance'; label: string; state: boolean | 'unknown'; word: string }

export type LocalConnections = { detected: number; rows: ToolRow[]; skipped: { name: string; why: string }[]; connected: string[] }

export function localConnections(opts: { cwd?: string; scope?: Scope; key?: string | null } = {}): LocalConnections {
  const cwd = opts.cwd ?? process.cwd()
  const scope = opts.scope ?? 'user'
  const detected = detectTools(cwd)
  const key = opts.key === undefined ? readToolKey() ?? readKey() : opts.key
  const ids = detected.map((t) => t.id)
  const plan = buildPlan({ tools: ids, scope, skill: true, cwd, key })
  const plain = key ? buildPlan({ tools: ids, scope, skill: true, cwd }) : plan
  const rows: ToolRow[] = []
  const connected: string[] = []
  plan.steps.forEach((s, i) => {
    let p = stepPresent(s)
    // An entry without the key is still connected; its tool signs in itself.
    let how = s.kind === 'tool' && p === true && carriesKey(s.target) ? ' (with your key)' : ''
    if (s.kind === 'tool' && p !== true && plain !== plan && stepPresent(plain.steps[i]) === true) { p = true; how = ' (signs in in the tool)' }
    const noun = s.kind === 'tool' ? 'connected' : 'installed'
    // A command target is 'unknown' only when the tool has no list to ask,
    // or its binary did not answer; a link means its binary is not here.
    const unknown = s.kind !== 'tool' ? '' : s.target.kind === 'command' ? 'kept by the tool itself; ask it'
      : s.target.kind === 'link' ? 'cannot be checked here, because its command is not on PATH' : 'its file has comments; look by hand'
    const word = p === true ? noun + how : p === 'unknown' ? unknown : `not ${noun}`
    const label = s.kind === 'tool' ? s.tool.name : s.kind === 'skill' ? `skill ${s.path}` : `guidance ${s.path}`
    if (s.kind === 'tool' && p === true) connected.push(s.tool.name)
    rows.push({ kind: s.kind, label, state: p, word })
  })
  return { detected: detected.length, rows, skipped: plan.skipped.map((s) => ({ name: s.tool.name, why: s.why })), connected }
}

/** The saved default repository, as the account names it, when it is one of
 *  the repositories the account can scan; otherwise null (bug 17). */
export const scannableOf = (saved: string | null, names: string[]): string | null =>
  (saved ? names.find((n) => same(n, saved)) ?? null : null)

/** The saved default, when the signed-in account can scan it. Null when it
 *  cannot, or when the list could not be read: a hint that names a
 *  repository the account cannot scan sends the person to a refusal. */
export async function scannableDefault(key: string): Promise<string | null> {
  const saved = defaultRepository()
  if (!saved) return null
  try {
    const names = repositoriesOf(await listRepositories(key)).filter((r) => !r.empty).map((r) => r.fullName)
    return scannableOf(saved, names)
  } catch { return null }
}

export type CheckId = 'signIn' | 'terms' | 'email' | 'app' | 'repositories' | 'plans' | 'cards' | 'tools'

export type CheckState = 'ready' | 'todo' | 'unknown' | 'info'

export type Check = { id: CheckId; label: string; state: CheckState; detail: string; fix?: string; required: boolean }

export type Readiness = {
  server: string
  signedIn: boolean
  ready: boolean
  account: Account | null
  repositories: string[]
  defaultRepository: string | null
  plans: Plan[]
  billing: Billing | null
  tools: LocalConnections
  checks: Check[]
}

const settled = async <T>(p: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> => {
  try { return { ok: true, value: await p } } catch (error) { return { ok: false, error } }
}

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e))

export async function readiness(key: string | null, opts: { cwd?: string; scope?: Scope } = {}): Promise<Readiness> {
  const tools = localConnections({ cwd: opts.cwd, scope: opts.scope })
  const toolsCheck: Check = {
    id: 'tools', label: 'Coding tools', required: false,
    state: tools.connected.length ? 'ready' : tools.detected ? 'todo' : 'info',
    detail: tools.connected.length ? `connected: ${tools.connected.join(', ')}` : tools.detected ? 'none of the tools on this machine is connected' : 'no supported coding tool found on this machine',
    ...(tools.connected.length ? {} : { fix: tools.detected ? 'npx sekura@latest init' : 'npx sekura@latest init --tools <tool>' }),
  }
  // The saved default is named only once the signed-in account is known to
  // scan it. After a logout and a sign-in as another account, status still
  // read "default Srivarsha1031/NodeGoat", the first account's repository
  // (Varsha's 0.5.20 test, 1 December 2026, bug 17).
  const base = { server: ENDPOINT, repositories: [] as string[], defaultRepository: null as string | null, plans: [] as Plan[], billing: null, tools }
  if (!key) {
    return {
      ...base, signedIn: false, ready: false, account: null,
      checks: [{ id: 'signIn', label: 'Signed in', state: 'todo', detail: 'not signed in here', fix: 'npx sekura@latest login', required: true }, toolsCheck],
    }
  }
  const got = await settled(getAccount(key))
  if (!got.ok) {
    const out = got.error instanceof SignedOut
    return {
      ...base, signedIn: false, ready: false, account: null,
      checks: [{
        id: 'signIn', label: 'Signed in', required: true, state: out ? 'todo' : 'unknown',
        detail: out ? `the key ${redact(key)} no longer works` : `the key ${redact(key)} could not be checked: ${why(got.error)}`,
        fix: out ? 'npx sekura@latest login' : undefined,
      }, toolsCheck],
    }
  }
  const account = got.value
  const [repos, plans, billing] = await Promise.all([settled(listRepositories(key)), settled(getPlans(key)), settled(getBilling(key))])
  const checks: Check[] = [{ id: 'signIn', label: 'Signed in', state: 'ready', detail: `as ${account.email ?? account.name ?? redact(key)}`, required: true }]
  const outdated = account.termsUpdated === true
  checks.push(account.termsAccepted === false || outdated
    ? { id: 'terms', label: 'Terms', state: 'todo', detail: outdated ? 'the Terms changed since you accepted them' : 'not accepted yet', fix: 'npx sekura@latest terms', required: true }
    : { id: 'terms', label: 'Terms', state: account.termsAccepted === true ? 'ready' : 'unknown', detail: account.termsAccepted === true ? 'accepted' : 'Sekura did not say', required: true })
  checks.push(account.emailVerified === false
    ? { id: 'email', label: 'Email', state: 'todo', detail: 'not verified; reports are only sent to a verified address', fix: `verify it at ${account.links?.dashboard ?? link('/app')}`, required: true }
    : { id: 'email', label: 'Email', state: account.emailVerified === true ? 'ready' : 'unknown', detail: account.emailVerified === true ? 'verified' : 'Sekura did not say', required: true })
  let names: string[] = []
  if (repos.ok) {
    const installs = repos.value.installations ?? []
    names = installs.flatMap((i) => i.repositories).filter((r) => !r.empty).map((r) => r.fullName)
    base.defaultRepository = scannableOf(defaultRepository(), names)
    const accounts = installs.map((i) => i.account).filter((a): a is string => !!a)
    const broken = installs.filter((i) => i.error && i.error !== 'partial').map((i) => `${i.account}: ${i.error}`)
    checks.push(installs.length
      ? { id: 'app', label: 'GitHub App', state: broken.length ? 'todo' : 'ready', detail: broken.length ? broken.join('; ') : `installed on ${accounts.join(', ') || `${installs.length} account${installs.length > 1 ? 's' : ''}`}`, ...(broken.length ? { fix: 'npx sekura@latest repos --add' } : {}), required: true }
      : { id: 'app', label: 'GitHub App', state: 'todo', detail: 'not installed on any GitHub account', fix: 'npx sekura@latest repos --add', required: true })
    checks.push(names.length
      ? { id: 'repositories', label: 'Repositories', state: 'ready', detail: `${names.length} Sekura can scan${base.defaultRepository ? `; default ${base.defaultRepository}` : ''}`, required: true }
      : { id: 'repositories', label: 'Repositories', state: 'todo', detail: 'none Sekura can scan yet', fix: 'npx sekura@latest repos --add', required: true })
  } else {
    checks.push({ id: 'app', label: 'GitHub App', state: 'unknown', detail: why(repos.error), required: true })
    checks.push({ id: 'repositories', label: 'Repositories', state: 'unknown', detail: 'could not be listed', required: true })
  }
  const active = plans.ok ? planLines(plans.value.plans ?? []) : []
  checks.push(plans.ok
    ? { id: 'plans', label: 'Plans', state: 'info', detail: active.length ? active.join('; ') : 'none active', required: false }
    : { id: 'plans', label: 'Plans', state: 'unknown', detail: why(plans.error), required: false })
  const cards = billing.ok ? cardLines(billing.value) : []
  checks.push(billing.ok
    ? { id: 'cards', label: 'Cards', state: 'info', detail: cards.length ? cards.join('; ') : 'none saved; a paid scan opens Stripe Checkout', required: false }
    : { id: 'cards', label: 'Cards', state: 'unknown', detail: why(billing.error), required: false })
  checks.push(toolsCheck)
  return {
    ...base, signedIn: true, account, repositories: names,
    plans: plans.ok ? plans.value.plans ?? [] : [], billing: billing.ok ? billing.value : null,
    ready: checks.every((c) => !c.required || c.state === 'ready'),
    checks,
  }
}

export const checkMark = (c: Check): string => (c.state === 'ready' ? tick : c.state === 'todo' ? cross : dot)

export function sayChecks(r: Readiness, opts: { fixes?: boolean; skip?: CheckId[] } = {}): void {
  for (const c of r.checks) {
    if (opts.skip?.includes(c.id)) continue
    say(`${checkMark(c)} ${c.label}: ${c.detail}`)
    if (opts.fixes && c.fix && c.state !== 'ready') say(`      ${c.fix.startsWith('npx ') ? `run ${c.fix}` : c.fix}`)
  }
}

export const readinessJson = (r: Readiness): Record<string, unknown> => ({
  server: r.server,
  signedIn: r.signedIn,
  ready: r.ready,
  account: r.account ? { email: r.account.email ?? null, name: r.account.name ?? null, termsAccepted: r.account.termsAccepted ?? null, emailVerified: r.account.emailVerified ?? null, freeScanAvailable: r.account.freeScanAvailable ?? null } : null,
  repositories: r.repositories,
  defaultRepository: r.defaultRepository,
  checks: r.checks,
  tools: r.tools,
})

export async function ensureSignedIn(flags: StepFlags & SignInFlags & { already?: boolean } = {}): Promise<Session> {
  const s = await obtainSession({ interactive: isInteractive(flags), legacy: flags.legacy, device: flags.device, browser: flags.browser, quiet: flags.json, already: flags.already })
  if (!s) {
    throw new Exit(EXIT.notSignedIn, isInteractive(flags)
      ? 'Not signed in; nothing was changed. Run npx sekura@latest login to try again.'
      : `Not signed in here, and there is no terminal to sign in from: ${SIGN_IN_HINT} in a terminal, or set SEKURA_API_KEY.`)
  }
  return s
}

async function refreshAccount(s: Session): Promise<Account | null> {
  try { s.account = await getAccount(s.key) } catch { return s.account }
  return s.account
}

/** What a person who has not accepted the Terms reads: the one step left
 *  and how to take it, not a fault. */
export const TERMS_LATER = 'One step before your first scan: accept the Terms. When you are ready, run npx sekura@latest terms.'

export type TermsStep = 'current' | 'accepted' | 'declined' | 'needed'

export async function ensureTerms(s: Session, flags: StepFlags & { accept?: TermsAccept; marketing?: boolean } = {}): Promise<TermsStep> {
  const interactive = isInteractive(flags)
  const a = s.account ?? await refreshAccount(s)
  if (a && a.termsAccepted === true && a.termsUpdated !== true) return 'current'
  try {
    const outcome = await termsFlow(s.key, { interactive, accept: flags.accept, marketing: flags.marketing })
    if (outcome === 'accepted') await refreshAccount(s)
    if (outcome === 'declined') {
      if (flags.soft) { say(`${dot} ${TERMS_LATER}`); return 'declined' }
      throw new Exit(EXIT.declined, 'Terms not accepted; nothing was started. Run npx sekura@latest terms when you are ready.')
    }
    return outcome
  } catch (e) {
    if (e instanceof Exit && e.code === EXIT.agreementRequired && flags.soft) { say(`${dot} ${e.message}`); return 'needed' }
    if (!isMissingRoute(e) && !(isToolError(e) && e.status === 403)) throw e
  }
  const page = a?.links?.dashboard ?? link('/app')
  say(`${dot} Accept the Terms before your first scan: ${page}`)
  if (interactive && await ask(`Open ${HOST} to do that now?`, { default: true, short: 'Open it now?' })) {
    const o = openTrusted(page, SEKURA_HOSTS, { browser: flags.browser })
    if (!o.opened) say(o.why === 'untrusted' ? `  ${NOT_OPENED} ${page}` : `  Open ${page}`)
    const r = await waitFor(`Accept the Terms on ${HOST}; this continues by itself (Enter skips)`, async () => {
      const now = await getAccount(s.key)
      s.account = now
      return now.termsAccepted !== false
    }, flags.wait)
    if (r === 'done') { say(`${tick} Terms accepted`); return 'accepted' }
  }
  if (flags.soft) return 'needed'
  throw new Exit(EXIT.accountNotReady, `The Terms are not accepted yet; finish at ${page}, then run the command again.`)
}

const INSTALL_WARNINGS: Record<string, (account: string) => string> = {
  github_sign_in_expired: (a) => `${a}: GitHub access has expired; run npx sekura@latest login to refresh it.`,
  installation_gone: (a) => `${a}: the Sekura GitHub App is no longer installed there.`,
  github_unavailable: (a) => `${a}: GitHub did not answer just now; try again in a minute.`,
  partial: (a) => `${a}: GitHub stopped answering part-way, so this list may be incomplete; try again in a minute.`,
}

export function sayInstallWarnings(list: Repositories): void {
  for (const i of list.installations ?? []) {
    const warn = i.error ? INSTALL_WARNINGS[i.error] : undefined
    if (warn) say(`${dot} ${warn(i.account ?? 'A GitHub account')}`)
  }
}

export const repositoriesOf = (list: Repositories): Repository[] => (list.installations ?? []).flatMap((i) => i.repositories)

export const installLink = (s: Session, list?: Repositories | null): string =>
  s.account?.links?.installGithubApp ?? list?.installUrl ?? s.account?.links?.start ?? link('/app/start')

export type AppStep = { installed: boolean; found: boolean; repositories: Repository[]; link: string; accounts?: string[] }

/** The GitHub accounts the App is installed on, as GitHub names them. */
const accountsOf = (list: { installations?: { account?: string }[] }): string[] =>
  [...new Set((list.installations ?? []).map((i) => i.account).filter((a): a is string => !!a))]

export async function ensureApp(s: Session, flags: StepFlags & { want?: string | null; add?: boolean } = {}): Promise<AppStep> {
  const interactive = isInteractive(flags)
  const want = flags.want ?? null
  if (!s.account) await refreshAccount(s)
  let list = await listRepositories(s.key, { refresh: flags.add === true })
  if (!flags.json) sayInstallWarnings(list)
  let repos = repositoriesOf(list)
  const covered = () => (want ? repos.some((r) => same(r.fullName, want)) : repos.length > 0)
  const url = installLink(s, list)
  // The App on the person's own GitHub account (29 November 2026). Repositories
  // reached only through someone else's installation, on an account where the
  // person collaborates, counted as "installed", so findsekura was never asked
  // to install the App on findsekura and was shown Tikka's repository instead.
  // Known only right after the GitHub-code sign-in; without it, as before.
  const own = s.githubLogin ?? null
  const onOwn = () => !own || accountsOf(list).some((a) => same(a, own))
  const ownMissing = !want && !flags.add && repos.length > 0 && !onOwn()
  if (covered() && !flags.add && !ownMissing) return { installed: true, found: true, repositories: repos, link: url, accounts: accountsOf(list) }
  const onGithub = /^https:\/\/github\.com\//.test(url)
  say(ownMissing
    ? `${dot} Sekura GitHub App not installed on ${own} yet. It reaches ${repos.length === 1 ? 'one repository' : `${repos.length} repositories`} through ${accountsOf(list).join(', ')}, where you collaborate.`
    : repos.length
      ? want && !covered() ? `${dot} ${want} is not one Sekura can scan yet: the Sekura GitHub App needs access to it.` : `${dot} To give Sekura more repositories, change the Sekura GitHub App's access.`
      : `${dot} Sekura GitHub App not installed yet, so there is nothing to scan.`)
  if (!interactive) {
    say('  Install it and choose repositories at:')
    say(`    ${url}`)
    if (flags.soft || covered()) return { installed: repos.length > 0, found: covered(), repositories: repos, link: url, accounts: accountsOf(list) }
    throw new Exit(EXIT.accountNotReady, `Sekura cannot scan ${want ?? 'any repository'} yet. Install the Sekura GitHub App at the link above, then run the command again.`, { installUrl: url })
  }
  if (!flags.add) {
    const go = await select({
      message: ownMissing ? `Install the Sekura GitHub App on ${own}?` : repos.length ? `Give Sekura access to ${want}?` : 'Install the Sekura GitHub App?',
      choices: [
        { name: `Yes, open ${onGithub ? 'github.com' : HOST} (GitHub asks which repositories)`, value: true },
        { name: repos.length ? 'No, pick from the repositories Sekura can already scan' : 'Not now', value: false },
      ],
    })
    if (!go) return { installed: repos.length > 0, found: false, repositories: repos, link: url, accounts: accountsOf(list) }
  }
  // The install link carries a long state token: printed after "Opened" it
  // wrapped back to the left edge and was no use to anyone (Varsha's test,
  // F8). Opened, it is not printed; otherwise it gets a line of its own.
  const opened = openTrusted(url, GITHUB_APP_HOSTS, { browser: flags.browser })
  if (opened.opened) say(`  Opened ${onGithub ? 'github.com' : HOST} in your browser.`)
  else { say(opened.why === 'untrusted' ? `  ${NOT_OPENED}` : '  Open this link to install it:'); say(`    ${url}`) }
  const before = new Set(repos.map((r) => r.fullName.toLowerCase()))
  const r = await waitFor('Finish the install on github.com; this continues by itself (Enter skips)', async () => {
    list = await listRepositories(s.key, { refresh: true })
    repos = repositoriesOf(list)
    if (want && repos.some((x) => same(x.fullName, want))) return true
    if (ownMissing) return accountsOf(list).some((a) => same(a, own!))
    // A first install is done when it lands, whatever was picked on GitHub.
    // Waiting only for this folder's repository kept the terminal at "press
    // Enter to skip" after the person had installed the App on another
    // account without it (Tikka, 1 December 2026).
    if (!before.size) return repos.length > 0
    return repos.some((x) => !before.has(x.fullName.toLowerCase()))
  }, flags.wait)
  const found = r === 'done'
  const hasWant = !!want && repos.some((x) => same(x.fullName, want))
  say(found
    ? `${tick} ${hasWant ? `Sekura can scan ${want}` : ownMissing ? `The Sekura GitHub App is installed on ${own}` : before.size ? 'Sekura can scan more repositories now' : 'The Sekura GitHub App is installed'}`
    : `${dot} Not there yet; you can finish the install later with npx sekura@latest repos --add`)
  if (found && want && !hasWant) say(`  ${want} was not among the repositories you chose; pick one below, or add it later with npx sekura@latest repos --add`)
  return { installed: repos.length > 0, found, repositories: repos, link: url, accounts: accountsOf(list) }
}

export async function ensureRepository(s: Session, flags: StepFlags & { repo?: string | null; save?: boolean } = {}): Promise<string | null> {
  const interactive = isInteractive(flags)
  const cwd = flags.cwd ?? process.cwd()
  const here = currentGithubRepo(cwd)
  const asked = flags.repo?.trim() || null
  const want = asked ?? here
  const keep = (name: string): string => { if (flags.save !== false) setDefaultRepository(name); return name }
  const app = await ensureApp(s, { ...flags, want, soft: asked ? flags.soft : true })
  const scannable = app.repositories.filter((r) => !r.empty)
  const find = (name: string | null) => (name ? scannable.find((r) => same(r.fullName, name)) : undefined)
  if (asked) {
    const hit = find(asked)
    if (hit) return keep(hit.fullName)
    if (app.repositories.some((r) => same(r.fullName, asked))) throw new Exit(EXIT.accountNotReady, `${asked} is empty, so there is nothing to scan.`)
    if (flags.soft) return null
    throw new Exit(EXIT.accountNotReady, `Sekura cannot scan ${asked} yet. Give the Sekura GitHub App access with npx sekura@latest repos --add.`, { installUrl: app.link })
  }
  if (!scannable.length) {
    if (flags.soft) return null
    throw new Exit(EXIT.accountNotReady, 'There is no repository Sekura can scan yet. Run npx sekura@latest repos --add.', { installUrl: app.link })
  }
  const hereRepo = find(here)
  const saved = find(defaultRepository())
  if (!interactive) {
    const pick = hereRepo ?? saved ?? (scannable.length === 1 ? scannable[0] : undefined)
    if (pick) return keep(pick.fullName)
    if (flags.soft) return null
    throw new Exit(EXIT.error, `Name the repository: Sekura can scan ${scannable.length}, and this folder is not one of them. Run npx sekura@latest repos to list them.`)
  }
  // Always asked, even with one repository (Sudhir, 29 November 2026: "why
  // did it pick nagiclaw?"). With one, the CLI used to choose it and print a
  // tick: the person saw a repository they had not named, from an account
  // they had forgotten the App was on, with no way to pick another. Nothing
  // about which repository is scanned happens without the person choosing it,
  // and the list always offers giving Sekura another one.
  let repos = app.repositories
  let accounts = app.accounts ?? []
  for (;;) {
    // Say where the list comes from: an installation the person made long
    // ago, or one on another account they collaborate on, otherwise looks
    // like Sekura found repositories by itself (29 November 2026: the App was
    // still on sekura-ai, and findsekura saw sekura-ai/nagiclaw).
    if (accounts.length) say(`${dot} Sekura GitHub App installed on ${accounts.join(', ')}. Repositories it can reach:`)
    const hereNow = find(here) ? repos.find((r) => same(r.fullName, here!)) : undefined
    const savedNow = repos.find((r) => same(r.fullName, defaultRepository() ?? ''))
    const first = hereNow ?? savedNow
    const ordered = first ? [first, ...repos.filter((r) => r !== first)] : repos
    const picked = await select<string>({
      message: 'Which repository should Sekura scan?',
      pageSize: 12,
      choices: [
        ...ordered.map((r) => ({
          name: `${r.fullName}${r === hereNow ? ' (this folder)' : r === savedNow ? ' (your default)' : ''}${r.private ? ' (private)' : ''}`,
          value: r.fullName,
          disabled: r.empty ? '(empty, nothing to scan)' : false,
        })),
        { name: 'Another repository: give Sekura access on GitHub', value: ADD_REPOSITORY },
        { name: 'Skip for now', value: '' },
      ],
    })
    if (picked !== ADD_REPOSITORY) return picked ? keep(picked) : null
    const again = await ensureApp(s, { ...flags, add: true })
    repos = again.repositories
    accounts = again.accounts ?? accounts
  }
}

const ADD_REPOSITORY = '\u0000add'
