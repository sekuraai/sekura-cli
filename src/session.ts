import {
  ISSUER, adoptSavedKey, credentialsPath, forgetKey, keyName, readKey, readSavedKey, readToolKey, redact, revokeKey,
  saveKey, saveToolKey, savedCredentials, type KeyKind, type Revoke,
} from './auth.js'
import { cliApi, getAccount, isMissingRoute, isToolError, SignedOut, type Account } from './api.js'
import { KEY_GONE } from './exit.js'
import { ENDPOINT, HOST } from './catalogue.js'
import { DEVICE_GRANT, TokenRouteMissing, form, pollForToken, type Poll } from './device.js'
import { reach, refusal, timed } from './errors.js'
import { signInHere as legacySignInHere } from './guide.js'
import { copyToClipboard, openLink, type Opened } from './open.js'
import { cross, dot, say, spinner, tick } from './ui.js'

/** `githubLogin` is known right after the GitHub-code sign-in, and lets the
 *  App step tell the person's own account from one they collaborate on. */
export type Session = { key: string; account: Account | null; kind: KeyKind | 'env'; fresh: boolean; githubLogin?: string | null }

export const GITHUB_DEVICE_PAGE = 'https://github.com/login/device'

export class LegacyServer extends Error {
  constructor() { super(`${HOST} does not offer the GitHub code sign-in yet`); this.name = 'LegacyServer' }
}

export type GithubCode = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval?: number }

export type SignedInAccount = { email?: string; name?: string | null; login?: string | null; created?: boolean; emailVerified?: boolean; termsState?: string }

export type GithubSignIn = { key: string; scope: string; account: SignedInAccount | null }

export async function startGithubSignIn(): Promise<GithubCode> {
  const r = await reach(`${ISSUER}/oauth/github/device`, form({ client_name: keyName(), resource: ENDPOINT }))
  if (r.status === 404) throw new LegacyServer()
  const data = (await r.json().catch(() => ({}))) as Record<string, unknown>
  if (!r.ok) throw new Error(refusal(data, r.status))
  if (typeof data.device_code !== 'string' || typeof data.user_code !== 'string') throw new Error(`${HOST} answered the sign-in without a code`)
  return {
    device_code: data.device_code,
    user_code: data.user_code,
    verification_uri: typeof data.verification_uri === 'string' && data.verification_uri.startsWith('https://github.com/') ? data.verification_uri : GITHUB_DEVICE_PAGE,
    expires_in: Number(data.expires_in) > 0 ? Number(data.expires_in) : 900,
    interval: Number(data.interval) > 0 ? Number(data.interval) : undefined,
  }
}

export async function pollGithubSignIn(code: GithubCode, opts: Poll = {}): Promise<GithubSignIn> {
  let data: Record<string, unknown>
  try {
    data = await pollForToken(
      () => fetch(`${ISSUER}/oauth/github/token`, timed(form({ grant_type: DEVICE_GRANT, device_code: code.device_code, resource: ENDPOINT }))),
      code,
      { ...opts, routeMayBeMissing: true, denied: 'the sign-in was cancelled on github.com' },
    )
  } catch (e) {
    if (e instanceof TokenRouteMissing) throw new LegacyServer()
    throw e
  }
  const account = data.account && typeof data.account === 'object' ? data.account as SignedInAccount : null
  return { key: String(data.access_token), scope: typeof data.scope === 'string' ? data.scope : '', account }
}

export type GithubShown = { userCode: string; uri: string; expiresIn: number; copied: boolean; opened: Opened }

export type GithubSignInOptions = Poll & { browser?: boolean; onCode?: (shown: GithubShown) => void }

export async function signInWithGithub(opts: GithubSignInOptions = {}): Promise<GithubSignIn> {
  const code = await startGithubSignIn()
  const copied = copyToClipboard(code.user_code)
  const opened = openLink(code.verification_uri, { browser: opts.browser })
  opts.onCode?.({ userCode: code.user_code, uri: code.verification_uri, expiresIn: code.expires_in, copied, opened })
  return pollGithubSignIn(code, opts)
}

/** already: the run is `login`, and a key that works means the person is
 *  signed in already. "Signed in to Sekura as X" read as a fresh sign-in,
 *  with no word on how to use another account (Varsha's 0.5.20 test,
 *  1 December 2026). */
export type SessionOptions = { quiet?: boolean; already?: boolean }

const who = (account: Account | SignedInAccount | null, key: string): string => account?.email ?? account?.name ?? redact(key)

export async function currentSession(opts: SessionOptions = {}): Promise<Session | null> {
  const tell = opts.quiet ? () => {} : say
  const fromEnv = !!process.env.SEKURA_API_KEY?.trim()
  const existing = readKey()
  if (!existing) return null
  const kind: Session['kind'] = fromEnv ? 'env' : savedCredentials()?.kind ?? 'legacy'
  try {
    const account = await getAccount(existing)
    if (!fromEnv) adoptSavedKey()
    if (opts.already) {
      tell(`${tick} Already signed in as ${who(account, existing)}${fromEnv ? ' (SEKURA_API_KEY)' : ''}. To use another account, ${fromEnv ? 'set SEKURA_API_KEY to its key' : 'run npx sekura@latest logout first'}.`)
    } else tell(`${tick} Signed in to Sekura as ${who(account, existing)}${fromEnv ? ' (SEKURA_API_KEY)' : ''}`)
    return { key: existing, account, kind, fresh: false }
  } catch (e) {
    if (!(e instanceof SignedOut)) {
      tell(`${dot} Using ${fromEnv ? 'the key in SEKURA_API_KEY' : `your saved Sekura key (${credentialsPath()})`}, ${redact(existing)}; Sekura could not confirm it: ${(e as Error).message}`)
      return { key: existing, account: null, kind, fresh: false }
    }
    if (fromEnv) { tell(`${cross} SEKURA_API_KEY is not a valid Sekura key (${e.message}); it was not used.`); return null }
    forgetKey()
    tell(`${dot} ${KEY_GONE} Sign in again below.`)
    return null
  }
}

export type SignInFlags = { legacy?: boolean; device?: boolean; browser?: boolean }

async function legacySession(flags: SignInFlags): Promise<Session | null> {
  const s = await legacySignInHere({ device: flags.device || flags.browser === false })
  if (!s) return null
  saveKey(s.key, s.account?.email, 'legacy')
  return { key: s.key, account: s.account, kind: 'legacy', fresh: true }
}

export async function signInFresh(flags: SignInFlags = {}): Promise<Session | null> {
  if (flags.legacy) return legacySession(flags)
  let stop = () => {}
  try {
    const signed = await signInWithGithub({
      browser: flags.browser,
      onCode: (c) => {
        say('  Sign in with GitHub. Your code:')
        say()
        say(`      ${c.userCode}${c.copied ? '    (copied to your clipboard)' : ''}`)
        say()
        say(c.opened.opened
          ? `  Opening ${c.uri}. Enter the code there and approve.`
          : `  On any device, open ${c.uri}, enter the code and approve.`)
        say()
        const minutes = Math.max(1, Math.round(c.expiresIn / 60))
        stop = spinner(`Waiting for approval on github.com (code expires in ${minutes} min)`)
      },
    })
    stop()
    let account: Account | null = null
    try { account = await getAccount(signed.key) } catch { account = null }
    const where = saveKey(signed.key, account?.email ?? signed.account?.email, 'cli')
    say(`${tick} Signed in as ${who(account ?? signed.account, signed.key)}${signed.account?.created ? '  (new account)' : ''}`)
    return { key: signed.key, account, kind: 'cli', fresh: true, githubLogin: signed.account?.login ?? null }
  } catch (e) {
    stop()
    if (e instanceof LegacyServer) return legacySession(flags)
    say(`${cross} ${(e as Error).message}`)
    return null
  }
}

export async function obtainSession(opts: SignInFlags & SessionOptions & { interactive: boolean }): Promise<Session | null> {
  const s = await currentSession({ quiet: opts.quiet, already: opts.already })
  if (s || !opts.interactive) return s
  return signInFresh(opts)
}

export type ToolKey = { key: string; separate: boolean; minted: boolean }

const mintedKeyOf = (data: Record<string, unknown>): string => {
  for (const field of ['key', 'access_token', 'token', 'apiKey']) {
    const v = data[field]
    if (typeof v === 'string' && v) return v
  }
  return ''
}

export const toolKeyName = (): string => `${keyName()} tools`

export async function toolKeyFor(session: Session): Promise<ToolKey> {
  if (session.kind !== 'cli') return { key: session.key, separate: false, minted: false }
  const saved = readSavedKey() === session.key ? readToolKey() : null
  if (saved) {
    try {
      await getAccount(saved)
      return { key: saved, separate: true, minted: false }
    } catch (e) {
      if (!(e instanceof SignedOut)) return { key: saved, separate: true, minted: false }
      saveToolKey(null)
    }
  }
  try {
    const made = mintedKeyOf(await cliApi(session.key, 'POST', '/keys', { name: toolKeyName() }))
    if (!made) throw new Error(`${HOST} answered without a key for your tools`)
    saveToolKey(made)
    return { key: made, separate: true, minted: true }
  } catch (e) {
    if (isMissingRoute(e) || (isToolError(e) && e.status === 403)) return { key: session.key, separate: false, minted: false }
    throw e
  }
}

export async function revokeSessionKey(key: string, endpoint = ENDPOINT, kind?: KeyKind): Promise<Revoke> {
  if (kind !== 'legacy' && endpoint === ENDPOINT) {
    try {
      await cliApi(key, 'POST', '/logout')
      return 'revoked'
    } catch (e) {
      if (e instanceof SignedOut) return 'revoked'
    }
  }
  return revokeKey(key, endpoint)
}
