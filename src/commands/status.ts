// `sekura status`: which tools are here, which carry Sekura, and whether the
// server answers. Reads only.

import { Command } from 'commander'
import { ENDPOINT, serverNote } from '../catalogue.js'
import type { Scope } from '../plan.js'
import { readKey, redact } from '../auth.js'
import { EXIT } from '../exit.js'
import { localConnections, readiness, readinessJson, sayChecks, type Readiness } from '../steps.js'
import { verifyEndpoint, type Verdict } from '../verify.js'
import { cross, dot, printJson, say, tick } from '../ui.js'

export type StatusOptions = { scope?: Scope; cwd?: string; verify?: boolean; json?: boolean; fixes?: boolean }

export type StatusResult = { readiness: Readiness | null; server: Verdict | null }

export async function runStatus(opts: StatusOptions): Promise<StatusResult> {
  const cwd = opts.cwd ?? process.cwd()
  const scope = opts.scope ?? 'user'
  const key = readKey()
  if (opts.json) {
    const server = opts.verify === false ? null : await verifyEndpoint(ENDPOINT, 8000, key)
    const r = await readiness(opts.verify === false ? null : key, { cwd, scope })
    printJson({ ...readinessJson(r), ...(opts.verify === false ? { signedIn: null, ready: null, keySaved: !!key } : {}), serverAnswers: server ? server.ok : null, serverDetail: server?.detail ?? null })
    return { readiness: r, server }
  }
  say()
  const note = serverNote()
  if (note) say(`  ${note}`)
  const local = localConnections({ cwd, scope })
  if (!local.detected) say('  No supported coding tool found on this machine.')
  // The tools that are connected (or cannot be checked) by name, and the
  // others found here in one line. Every tool on the machine was listed,
  // twelve of them "not connected" (Varsha's 0.5.20 test, 1 December 2026).
  const seen: (boolean | 'unknown')[] = []
  let others = 0
  for (const row of local.rows) {
    if (row.kind === 'tool') {
      seen.push(row.state)
      if (row.state === false) { others++; continue }
    }
    say(`${row.state === true ? tick : row.state === 'unknown' ? dot : cross} ${row.label}: ${row.word}`)
  }
  for (const s of local.skipped) say(`${dot} ${s.name}: ${s.why}`)
  if (seen.length && !local.skipped.length && seen.every((p) => p === false)) say(`${dot} Nothing on this machine is connected to Sekura.`)
  if (others) say(`${dot} ${others}${seen.some((p) => p !== false) ? ' other' : ''} supported ${others === 1 ? 'tool' : 'tools'} found, not connected: npx sekura@latest init connects them`)
  let result: StatusResult = { readiness: null, server: null }
  if (opts.verify !== false) {
    const server = await verifyEndpoint(ENDPOINT, 8000, key)
    say(`${server.ok ? tick : cross} ${server.detail}`)
    const r = await readiness(key, { cwd, scope })
    result = { readiness: r, server }
    const signIn = r.checks.find((c) => c.id === 'signIn')
    if (!key) say(`${dot} Not signed in here: run npx sekura@latest login`)
    else if (r.signedIn) say(`${tick} Signed in to Sekura as ${r.account?.email ?? r.account?.name ?? redact(key)}`)
    else say(`${cross} The saved key ${redact(key)} ${signIn?.state === 'todo' ? 'no longer works: run npx sekura@latest login' : `could not be checked: ${signIn?.detail ?? ''}`}`)
    if (r.signedIn) {
      sayChecks(r, { fixes: opts.fixes, skip: ['signIn', 'tools'] })
      say(r.ready ? `${tick} Ready to scan: npx sekura@latest scan` : `${dot} Not ready to scan yet: npx sekura@latest doctor says what is left`)
    }
  }
  say()
  return result
}

export const statusExitCode = (r: StatusResult): number =>
  !r.readiness ? EXIT.done : !r.readiness.signedIn ? EXIT.notSignedIn : r.readiness.ready ? EXIT.done : EXIT.accountNotReady

export const statusCommand = new Command('status')
  .alias('account')
  .description('Show your Sekura account (sign-in, Terms, GitHub App, repositories, plans, cards) and which tools here are connected.')
  .option('--scope <scope>', 'user or project', 'user')
  .option('--no-verify', 'only look at this machine; do not ask the Sekura server')
  .option('--json', 'print the checklist as JSON on stdout')
  .action(async (opts: { scope: Scope; verify?: boolean; json?: boolean }) => { await runStatus(opts) })
