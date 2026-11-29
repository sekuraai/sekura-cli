import { Command } from 'commander'
import { EXIT, Exit } from '../exit.js'
import { requireKey } from '../flow.js'
import { isMissingRoute, isToolError } from '../api.js'
import { link } from '../catalogue.js'
import { getTerms, showTerms, termsCurrent, termsFlow, type Terms } from '../terms.js'
import { dot, interactive, print, printJson, say, tick } from '../ui.js'

export type TermsOptions = { json?: boolean; accept?: boolean; termsVersion?: string; textHash?: string; marketing?: boolean; full?: boolean }

async function read(key: string): Promise<Terms> {
  try { return await getTerms(key) } catch (e) {
    if (isMissingRoute(e)) throw new Exit(EXIT.accountNotReady, `This Sekura server does not show the Terms in the terminal yet. Read and accept them at ${link('/app')}.`)
    if (isToolError(e, 'cli_sign_in_required') || (isToolError(e) && e.status === 403)) throw new Exit(EXIT.notSignedIn, 'This key cannot accept the Terms. Run npx sekura@latest login to sign in with GitHub, then try again.')
    throw e
  }
}

export async function runTerms(opts: TermsOptions = {}): Promise<number> {
  const key = requireKey()
  const terms = await read(key)
  if (opts.json && !opts.accept) {
    printJson(opts.full ? terms : { ...terms, documents: (terms.documents ?? []).map(({ text: _text, ...d }) => d) })
    return EXIT.done
  }
  if (opts.full && !opts.accept) {
    for (const d of terms.documents ?? []) { if (d.text) { print(d.text); print() } }
    return EXIT.done
  }
  if (termsCurrent(terms)) {
    if (opts.json) printJson({ state: terms.state, version: terms.version })
    else { showTerms(terms); say(`${tick} You have accepted these Terms.`); say() }
    return EXIT.done
  }
  const named = opts.accept
  if (named && (!opts.termsVersion || !opts.textHash)) {
    throw new Exit(EXIT.agreementRequired, `--accept needs the version and text hash you read: npx sekura@latest terms --accept --terms-version ${terms.version} --text-hash ${terms.textHash}`, { version: terms.version, textHash: terms.textHash })
  }
  if (!named && !interactive()) {
    showTerms(terms)
    throw new Exit(EXIT.agreementRequired, `Not accepted yet. To accept without a terminal: npx sekura@latest terms --accept --terms-version ${terms.version} --text-hash ${terms.textHash}`, { version: terms.version, textHash: terms.textHash })
  }
  const outcome = await termsFlow(key, {
    interactive: !named && interactive(),
    accept: named ? { version: opts.termsVersion!, textHash: opts.textHash! } : undefined,
    marketing: opts.marketing,
  })
  if (opts.json) printJson({ state: outcome === 'declined' ? terms.state : 'current', version: terms.version, outcome })
  if (outcome === 'declined') { say(`${dot} Not accepted. A scan cannot start before that.`); say(); return EXIT.declined }
  say()
  return EXIT.done
}

export const termsCommand = new Command('terms')
  .description('Show the Sekura Terms and accept them here.')
  .option('--json', 'print the Terms, their version and text hash as JSON on stdout')
  .option('--full', 'print the full text of each document')
  .option('--accept', 'accept without being asked; needs --terms-version and --text-hash from --json')
  .option('--terms-version <version>', 'the version you read')
  .option('--text-hash <hash>', 'the text hash you read')
  .option('--marketing', 'also agree to product emails')
  .option('--no-marketing', 'do not agree to product emails')
  .action(async (opts: TermsOptions) => { process.exitCode = await runTerms(opts) })
