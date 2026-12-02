// `sekura login`: sign in here (in the browser, or with a code on another
// device) and put the key into every tool already connected, and stop
// there. For someone who skipped the sign-in during init or revoked the key.
// It went on into the Terms and "Which repository should Sekura scan?"
// (Varsha's test, R6); signing in is not a request to scan. `sekura logout`:
// forget the saved key.

import { Command } from 'commander'
import { applyStep, buildPlan, detectTools, stepPresent } from '../plan.js'
import { ENDPOINT, KEYS_PAGE, carriesKey, serverNote } from '../catalogue.js'
import { credentialsPath, forgetKey, hostOf, readSavedKey, savedCredentials } from '../auth.js'
import { EXIT, Exit } from '../exit.js'
import { howToScan, toolLogin } from '../guide.js'
import { revokeSessionKey, toolKeyFor, toolKeyName } from '../session.js'
import { ensureSignedIn, ensureTerms, scannableDefault, TERMS_LATER } from '../steps.js'
import { defaultRepository, setDefaultRepository } from '../state.js'
import type { Wait } from '../ui.js'
import { cross, dot, say, tick } from '../ui.js'

/** A tool name that names two things ("Devin Desktop and the Devin CLI")
 *  takes a plural verb: "Devin Desktop and the Devin CLI keep their own
 *  sign-in", not "keeps its" (Varsha's test, R6). */
export const plural = (name: string): boolean => / and /.test(name)

export type LoginOptions = { cwd?: string; device?: boolean; legacyLogin?: boolean; browser?: boolean; wait?: Wait }

export async function runLogin(opts: LoginOptions): Promise<number> {
  const cwd = opts.cwd ?? process.cwd()
  const interactive = !!(process.stdin.isTTY && process.stderr.isTTY)
  say()
  const note = serverNote()
  if (note) say(`  ${note}`)
  const session = await ensureSignedIn({ interactive, legacy: opts.legacyLogin, device: opts.device, browser: opts.browser, already: true })

  let toolKey = session.key
  try {
    const t = await toolKeyFor(session)
    toolKey = t.key
    if (t.minted) say(`${tick} Made a separate key for your coding tools ("${toolKeyName()}"); your sign-in key stays in ${credentialsPath()}`)
  } catch (e) {
    if (session.kind === 'cli') throw new Exit(EXIT.error, `Could not make a key for your coding tools: ${(e as Error).message}`)
  }

  // The tools Sekura is already in (user scope), with or without a key,
  // get the entry again with this key.
  const ids = detectTools(cwd).map((t) => t.id)
  const plain = buildPlan({ tools: ids, scope: 'user', skill: false, cwd })
  const connected = plain.steps.flatMap((s) => (s.kind === 'tool' && stepPresent(s) !== false ? [s.tool.id] : []))
  const keyed = buildPlan({ tools: connected, scope: 'user', skill: false, cwd, key: toolKey })
  let failed = 0
  const names: string[] = []
  if (keyed.steps.length) say()
  for (const s of keyed.steps) {
    if (s.kind !== 'tool') continue
    names.push(s.tool.name)
    if (!carriesKey(s.target)) {
      const cmd = toolLogin(s)
      if (cmd) say(`${dot} ${s.tool.name} ${plural(s.tool.name) ? 'keep their' : 'keeps its'} own sign-in: run ${cmd} when you first use it there`)
      continue
    }
    const r = applyStep(s)
    if (r.status === 'written' || r.status === 'ran') say(`${tick} ${s.tool.name}: ${r.where}`)
    else if (r.status === 'unchanged') say(`${tick} ${s.tool.name}: already has this key`)
    else if (r.status === 'by-hand') say(`${dot} ${s.tool.name}: ${r.where}: ${r.why}; add the header by hand with the key in ${credentialsPath()}`)
    else if (r.status === 'failed') { failed++; say(`${cross} ${s.tool.name}: ${r.where}: ${r.why}`) }
  }
  if (!names.length) say(`${dot} No tool on this machine has Sekura yet: run npx sekura@latest init.`)

  const a = session.account
  // Asked here, not reported as a fault with a command to go and run (Sudhir,
  // 1 December 2026, on Tikka's run: "Terms not accepted yet. A scan cannot
  // start before that" read as an error and was "not polished"). A person
  // who says Not now hears what it is for, and how to come back to it.
  if (a?.termsAccepted === false || a?.termsUpdated === true) {
    say()
    if (interactive) await ensureTerms(session, { interactive, soft: true })
    else say(`${dot} ${TERMS_LATER}`)
  }
  if (names.length) { say(); howToScan(names, await scannableDefault(session.key), a) }
  say()
  return failed
}

export const loginCommand = new Command('login')
  .description('Sign in to Sekura with a GitHub code and give your connected tools a key.')
  .option('--legacy-login', 'sign in on a Sekura page instead of with a GitHub code')
  .option('--device', 'with --legacy-login: sign in with a code on another device')
  .option('--no-browser', 'print links instead of opening them')
  .action(async (opts: { device?: boolean; legacyLogin?: boolean; browser?: boolean }) => {
    process.exitCode = (await runLogin({ device: opts.device, legacyLogin: opts.legacyLogin, browser: opts.browser })) ? EXIT.error : EXIT.done
  })

export async function runLogout(): Promise<void> {
  say()
  const saved = savedCredentials()
  const key = readSavedKey()
  if (!saved || !key) {
    say(`${dot} No saved key at ${credentialsPath()}`)
    if (process.env.SEKURA_API_KEY?.trim()) say(`${dot} SEKURA_API_KEY is set. That key is yours, so it was left alone.`)
    say()
    return
  }
  if (saved.kind === 'cli') {
    const r = await revokeSessionKey(key, ENDPOINT, 'cli')
    say(r === 'revoked' ? `${tick} Revoked your sign-in key on ${hostOf(ENDPOINT)}` : `${dot} ${hostOf(ENDPOINT)} did not revoke your sign-in key from here. Revoke it at ${KEYS_PAGE}.`)
  }
  say(forgetKey() ? `${tick} Removed it from ${credentialsPath()}` : `${dot} No saved key at ${credentialsPath()}`)
  // The default repository belongs to the account that chose it: kept, it
  // was named to the next account that signed in here (Varsha's 0.5.20
  // test, 1 December 2026, bug 17).
  const repository = defaultRepository()
  if (repository) { setDefaultRepository(null); say(`${tick} Forgot your default repository, ${repository}`) }
  say(saved.kind === 'cli'
    ? `  The key your coding tools use was made from this sign-in, so Sekura ends it too. Run npx sekura@latest to sign in again and give them a new one.`
    : `  Tools that were given the key keep it until you run npx sekura@latest uninstall. To end it everywhere: ${KEYS_PAGE}.`)
  say()
}

export const logoutCommand = new Command('logout')
  .description('Sign out here: revoke the sign-in key on Sekura and forget it on this machine.')
  .action(async () => { await runLogout() })
