import { cliApi, isToolError, type Json } from './api.js'
import { EXIT, Exit } from './exit.js'
import { select, ask, c, dot, say, tick } from './ui.js'

export type TermsDocument = { id?: string; title?: string; version?: string; effectiveDate?: string; url?: string; text?: string }

export type Terms = {
  state: string
  version: string
  text: string
  textHash: string
  marketingText?: string
  documents?: TermsDocument[]
}

export type TermsAccept = { version: string; textHash: string }

export type TermsOutcome = 'current' | 'accepted' | 'declined'

export const termsCurrent = (t: Pick<Terms, 'state'>): boolean => t.state === 'current'

export async function getTerms(key: string): Promise<Terms> {
  const t = await cliApi<Terms>(key, 'GET', '/terms')
  if (typeof t.version !== 'string' || typeof t.textHash !== 'string' || typeof t.text !== 'string') {
    throw new Error('Sekura answered the Terms without their text; try again in a minute')
  }
  return t
}

export const acceptTerms = (key: string, accept: TermsAccept, marketing: boolean): Promise<Json> =>
  cliApi(key, 'POST', '/terms', { version: accept.version, textHash: accept.textHash, accept: true, marketing })

/** The Terms as they print: the sentence agreed to, each document with its
 *  link in an aligned column, the version dim (29 November 2026). */
export function showTerms(t: Terms): void {
  for (const line of t.text.split('\n')) say(`  ${line}`)
  const documents = (t.documents ?? []).filter((d) => d.url)
  if (documents.length) {
    const w = Math.max(...documents.map((d) => (d.title ?? 'Document').length))
    say()
    for (const d of documents) say(`  ${(d.title ?? 'Document').padEnd(w)}   ${c.dim(d.url!)}`)
  }
  say(`  ${c.dim(`Version ${t.version}`)}`)
  say()
}

export type TermsFlowOptions = {
  interactive: boolean
  accept?: TermsAccept
  marketing?: boolean
  command?: string
}

const changed = (e: unknown): boolean => isToolError(e, 'terms_changed') || (isToolError(e) && e.status === 409)

export async function termsFlow(key: string, opts: TermsFlowOptions): Promise<TermsOutcome> {
  const command = opts.command ?? 'sekura terms'
  let terms = await getTerms(key)
  if (termsCurrent(terms)) return 'current'
  if (opts.accept) {
    try {
      await acceptTerms(key, opts.accept, opts.marketing === true)
    } catch (e) {
      if (changed(e)) throw new Exit(EXIT.agreementRequired, `The Terms are not the ones you named (they are now version ${terms.version}). Run ${command} --json to read them, then accept that version and textHash.`, { version: terms.version, textHash: terms.textHash })
      throw e
    }
    say(`${tick} Terms accepted (version ${opts.accept.version})`)
    return 'accepted'
  }
  if (!opts.interactive) {
    throw new Exit(EXIT.agreementRequired, `The Sekura Terms have to be accepted before a scan can start, and there is no terminal to ask in. Run ${command} in a terminal, or read them with ${command} --json and accept with ${command} --accept --terms-version ${terms.version} --text-hash ${terms.textHash}.`, { version: terms.version, textHash: terms.textHash })
  }
  for (let attempt = 0; attempt < 3; attempt++) {
    if (terms.state === 'outdated') say(`${dot} The Sekura Terms have changed since you accepted them.`)
    showTerms(terms)
    const answer = await select({
      message: 'Do you accept?',
      choices: [
        { name: 'I accept', value: true },
        { name: 'Not now', value: false },
      ],
      default: false,
    })
    if (!answer) return 'declined'
    let marketing = opts.marketing === true
    if (opts.marketing === undefined && terms.marketingText) marketing = await ask(terms.marketingText.replace(/\.$/, '?'), { default: false, short: 'Send me product news?' })
    try {
      await acceptTerms(key, { version: terms.version, textHash: terms.textHash }, marketing)
      say(`${tick} Terms accepted (version ${terms.version})`)
      return 'accepted'
    } catch (e) {
      if (!changed(e)) throw e
      say(`${dot} The Terms changed while you were reading. Here they are again.`)
      terms = await getTerms(key)
      if (termsCurrent(terms)) return 'current'
    }
  }
  throw new Exit(EXIT.error, `The Terms kept changing; run ${command} again in a minute.`)
}
