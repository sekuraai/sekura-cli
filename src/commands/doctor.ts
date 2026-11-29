import { Command } from 'commander'
import { ENDPOINT, serverNote } from '../catalogue.js'
import { readKey } from '../auth.js'
import { EXIT } from '../exit.js'
import type { Scope } from '../plan.js'
import { readiness, readinessJson, sayChecks } from '../steps.js'
import { verifyEndpoint } from '../verify.js'
import { cross, dot, printJson, say, tick } from '../ui.js'

export async function runDoctor(opts: { scope?: Scope; cwd?: string; json?: boolean } = {}): Promise<number> {
  const key = readKey()
  const [server, r] = await Promise.all([verifyEndpoint(ENDPOINT, 8000, key), readiness(key, { cwd: opts.cwd, scope: opts.scope })])
  const code = !r.signedIn ? EXIT.notSignedIn : !r.ready ? EXIT.accountNotReady : server.ok ? EXIT.done : EXIT.error
  if (opts.json) {
    printJson({ ...readinessJson(r), serverAnswers: server.ok, serverDetail: server.detail, exitCode: code })
    return code
  }
  say()
  const note = serverNote()
  if (note) say(`  ${note}`)
  say(`${server.ok ? tick : cross} Server: ${server.detail}`)
  sayChecks(r, { fixes: true })
  say()
  const left = r.checks.filter((c) => c.required && c.state !== 'ready')
  if (!r.signedIn) say(`${dot} Not signed in: run npx sekura@latest login`)
  else if (left.length) say(`${dot} ${left.length} thing${left.length > 1 ? 's' : ''} left before a scan can start. npx sekura@latest walks through ${left.length > 1 ? 'them' : 'it'}.`)
  else say(`${tick} Everything is ready: npx sekura@latest scan`)
  say()
  return code
}

export const doctorCommand = new Command('doctor')
  .description('Check everything a scan needs (sign-in, Terms, email, GitHub App, repositories, tools) and say what to run for each thing that is not ready.')
  .option('--scope <scope>', 'user or project', 'user')
  .option('--json', 'print the checklist as JSON on stdout')
  .action(async (opts: { scope: Scope; json?: boolean }) => { process.exitCode = await runDoctor(opts) })
