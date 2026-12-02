#!/usr/bin/env node
// sekura: connect your coding tool to Sekura in one command.
//
//   npx sekura@latest init      (a bare `npx sekura@latest` runs init too)
//
// Sekura's MCP server is remote (https://sekura.ai/mcp), so this package
// runs no server: it writes the server's address into the tools on this
// machine, installs the skill that teaches an agent the quote-then-confirm
// rule, and then finishes getting started in the terminal. Once the plan is
// agreed it signs in on a sekura.ai page (or with a code, where the browser
// is on another device) and gives the resulting key to each tool, so none
// of them asks, then helps with the Terms, the GitHub App and a repository.

import { createRequire } from 'node:module'
import { COMMANDS, ENDPOINT_FLAG, ENDPOINT_VAR, endpointFromArgv, parseOrigin, unknownCommand } from './origin.js'
import { say } from './ui.js'

const fail = (message: string, code = 1): never => {
  say(); say(`  ${message}`); say()
  process.exit(code)
}

const flag = endpointFromArgv(process.argv.slice(2))
if (flag !== null) {
  try { process.env[ENDPOINT_VAR] = `${parseOrigin(flag)}/mcp` } catch (e) { fail((e as Error).message) }
} else if (process.env[ENDPOINT_VAR]?.trim()) {
  try { process.env[ENDPOINT_VAR] = `${parseOrigin(process.env[ENDPOINT_VAR]!)}/mcp` } catch (e) { fail(`${ENDPOINT_VAR}: ${(e as Error).message}`) }
}

const stray = unknownCommand(process.argv.slice(2))
if (stray !== null) {
  fail(`Unknown command ${stray}. Commands: ${COMMANDS.filter((c) => c !== 'help').join(', ')}.\n  To set up and scan from this terminal: npx sekura@latest, then npx sekura@latest scan owner/repo (quoted first, started only after you agree).`)
}

const { Command } = await import('commander')
const { initCommand } = await import('./commands/init.js')
const { statusCommand } = await import('./commands/status.js')
const { uninstallCommand } = await import('./commands/uninstall.js')
const { loginCommand, logoutCommand } = await import('./commands/login.js')
const { doctorCommand } = await import('./commands/doctor.js')
const { termsCommand } = await import('./commands/terms.js')
const { reposCommand } = await import('./commands/repos.js')
const { scanCommand } = await import('./commands/scan.js')
const { scansCommand } = await import('./commands/scans.js')
const { findingsCommand } = await import('./commands/findings.js')
const { reportCommand } = await import('./commands/report.js')
const { plansCommand, planCommand } = await import('./commands/plans.js')
const { payCommand } = await import('./commands/pay.js')
const { billingCommand } = await import('./commands/billing.js')
const { DOCS, SUPPORT } = await import('./catalogue.js')
const { Exit, exitCodeFor, messageFor } = await import('./exit.js')
const { SignedOut, ToolError } = await import('./api.js')

const { version } = createRequire(import.meta.url)('../package.json') as { version: string }

const program = new Command()
program
  .name('sekura')
  .description(`Set up Sekura and scan your GitHub repositories from the terminal, and connect your coding tools.\n\n  npx sekura@latest         sign in, the Terms, the GitHub App, a repository and a first scan\n  npx sekura@latest scan    quote a scan; it starts only after you agree\n\nDocumentation: ${DOCS}\nSupport: ${SUPPORT}`)
  .version(version)
  .option(`${ENDPOINT_FLAG} <url>`, `the Sekura server to use instead of https://sekura.ai, such as https://dev.sekura.ai or http://127.0.0.1:8787 (also ${ENDPOINT_VAR})`)
  .addCommand(initCommand, { isDefault: true })
  .addCommand(loginCommand)
  .addCommand(logoutCommand)
  .addCommand(statusCommand)
  .addCommand(doctorCommand)
  .addCommand(termsCommand)
  .addCommand(reposCommand)
  .addCommand(scanCommand)
  .addCommand(scansCommand)
  .addCommand(findingsCommand)
  .addCommand(reportCommand)
  .addCommand(plansCommand)
  .addCommand(planCommand)
  .addCommand(billingCommand)
  .addCommand(payCommand)
  .addCommand(uninstallCommand)

try {
  await program.parseAsync(process.argv)
} catch (e) {
  if ((e as Error)?.name === 'ExitPromptError') process.exit(130)
  if (e instanceof Exit) {
    // Loaded here, not at the top: shared.js reads the server address, which
    // --endpoint sets only after this file starts.
    const { personText } = await import('./commands/shared.js')
    if (e.message) { say(); say(`  ${personText(e.message)}`); say() }
    process.exit(e.code)
  }
  // A refusal that no command turned into an Exit is still the person's to
  // read, with its commands (Varsha's 0.5.20 test, 1 December 2026).
  if (e instanceof ToolError) {
    const { refusalText } = await import('./commands/shared.js')
    fail(refusalText(e), exitCodeFor(e))
  }
  if (e instanceof SignedOut) fail(messageFor(e), exitCodeFor(e))
  fail(`${(e as Error).message}\n  If this keeps happening, write to ${SUPPORT}.`)
}
