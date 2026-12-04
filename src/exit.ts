import { SignedOut, ToolError } from './api.js'

export const EXIT = {
  done: 0,
  error: 1,
  stoppedWaiting: 2,
  declined: 3,
  notSignedIn: 4,
  accountNotReady: 5,
  agreementRequired: 6,
  paymentNeedsBrowser: 7,
} as const

export type ExitCode = (typeof EXIT)[keyof typeof EXIT]

export class Exit extends Error {
  readonly code: ExitCode
  readonly data?: Record<string, unknown>
  constructor(code: ExitCode, message = '', data?: Record<string, unknown>) {
    super(message)
    this.name = 'Exit'
    this.code = code
    this.data = data
  }
}

export const SIGN_IN_HINT = 'run npx sekura@latest login'

/** A saved key the server refused, in one plain sentence. The server's own
 *  reason was put in brackets inside the sentence, and it carries brackets
 *  and its own "connect Sekura again" too, so the line read "(this connection
 *  is no longer valid (it may have been revoked …); connect Sekura again);
 *  sign in again" (Sudhir, 4 December 2026). Each caller adds its next step. */
export const KEY_GONE = 'Your saved Sekura key no longer works; it may have been revoked under Settings → Agents and API keys.'

const NOT_READY = new Set(['account_not_ready', 'consent_required', 'signature_required', 'no_repositories', 'not_granted', 'github_sign_in_expired', 'email_not_verified'])

export function exitCodeFor(e: unknown): ExitCode {
  if (e instanceof Exit) return e.code
  if (e instanceof SignedOut) return EXIT.notSignedIn
  if (e instanceof ToolError) {
    if (e.code === 'invalid_token' || e.status === 401) return EXIT.notSignedIn
    if (NOT_READY.has(e.code)) return EXIT.accountNotReady
    if (e.code === 'payment_required') return EXIT.paymentNeedsBrowser
  }
  return EXIT.error
}

export function messageFor(e: unknown): string {
  if (e instanceof SignedOut) return `${KEY_GONE} To sign in again, ${SIGN_IN_HINT}.`
  if (e instanceof ToolError) return e.link ? `${e.message} ${e.link}` : e.message
  return e instanceof Error ? e.message : String(e)
}

export const toExit = (e: unknown): Exit =>
  e instanceof Exit ? e : new Exit(exitCodeFor(e), messageFor(e), e instanceof ToolError ? { code: e.code, ...e.data } : undefined)
