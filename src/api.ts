// The Sekura tools the CLI calls itself, over the same MCP endpoint the
// coding tools use. The server is stateless JSON-RPC over POST and answers
// in plain JSON, so no session and no MCP library: one request per call.

import { ENDPOINT, ORIGIN } from './catalogue.js'
import { USER_AGENT, reach, serverTrouble } from './errors.js'

export class SignedOut extends Error {
  constructor(detail: string) { super(detail); this.name = 'SignedOut' }
}

export type Json = Record<string, unknown>

export class ToolError extends Error {
  readonly op: string
  readonly code: string
  readonly data: Json
  readonly link?: string
  readonly status?: number
  constructor(o: { op: string; code: string; message: string; data?: Json; link?: string; status?: number }) {
    super(o.message)
    this.name = 'ToolError'
    this.op = o.op
    this.code = o.code
    this.data = o.data ?? {}
    this.link = o.link
    this.status = o.status
  }
}

/**
 * One form of a scan id everywhere: the bare uuid. The dashboard's links
 * carry it as ss-<uuid>, so a person who copied one passed that to
 * `report`, which echoed it back, while `scan show` printed the bare form:
 * the same scan under two names (Varsha's 0.5.20 test, 1 December 2026,
 * bug 7). Every command that takes a scan id accepts both, and every line
 * that prints one prints this. The server reads both forms too.
 */
export const bareScanId = (raw: string): string => raw.trim().replace(/^ss-/i, '')

export const isToolError = (e: unknown, code?: string): e is ToolError =>
  e instanceof ToolError && (code === undefined || e.code === code)

export type Reply<T> = { text: string; data: T }

export type CallOptions = { timeoutMs?: number }

let nextId = 1

const parsedBlock = (content: unknown): Json | null => {
  for (const c of Array.isArray(content) ? content : []) {
    if (c?.type !== 'text' || typeof c.text !== 'string') continue
    try {
      const v = JSON.parse(c.text) as unknown
      if (v && typeof v === 'object' && !Array.isArray(v)) return v as Json
    } catch { continue }
  }
  return null
}

const firstText = (content: unknown): string => {
  const c = Array.isArray(content) ? content[0] : null
  return c?.type === 'text' && typeof c.text === 'string' ? c.text : ''
}

export async function call<T = Json>(key: string, op: string, args: Json = {}, opts: CallOptions = {}): Promise<Reply<T>> {
  const r = await reach(ENDPOINT, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'user-agent': USER_AGENT },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method: 'tools/call', params: { name: op, arguments: args } }),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  })
  const body = (await r.json().catch(() => null)) as Record<string, any> | null
  if (r.status === 401) throw new SignedOut(body?.error_description || 'the key is no longer valid')
  if (r.status >= 500 || (!r.ok && !body?.error_description)) throw new Error(serverTrouble(r.status))
  if (!r.ok || !body) {
    throw new ToolError({
      op, status: r.status,
      code: typeof body?.error === 'string' ? body.error : 'unavailable',
      message: `Sekura did not answer ${op}${body?.error_description ? `: ${body.error_description}` : ''}`,
    })
  }
  if (body.error) {
    throw new ToolError({
      op, code: 'rpc_error',
      message: `Sekura could not answer ${op}${typeof body.error.message === 'string' ? `: ${body.error.message}` : ''}`,
      data: { rpcCode: body.error.code },
    })
  }
  const result = body.result ?? {}
  const structured = result.structuredContent && typeof result.structuredContent === 'object' ? result.structuredContent as Json : null
  const text = firstText(result.content)
  // A refusal comes in two forms. The server marks it isError for this CLI
  // (it knows the user-agent), and answers other clients with ok: false and
  // the code in structuredContent, without isError, so an agent shows a 409
  // or the Checkout hand-off as an answer rather than a fault. Read only
  // isError, a CLI whose user-agent was lost would take a refusal for a
  // quote and ask "Do you agree?" over it (coordinator, 1 December 2026).
  const refused = structured?.ok === false && typeof structured.code === 'string'
  if (result.isError || refused) {
    const data = structured ?? parsedBlock(result.content) ?? {}
    const link = typeof data.link === 'string' ? data.link : undefined
    const sentence = link && text.endsWith(` ${link}`) ? text.slice(0, -link.length - 1) : text
    throw new ToolError({ op, code: typeof data.code === 'string' ? data.code : 'refused', message: sentence || `Sekura refused ${op}`, data, link })
  }
  const data = structured ?? parsedBlock(result.content)
  if (!data) throw new Error(`Sekura ${op}: no data in the answer`)
  return { text: typeof data.text === 'string' && data.text ? data.text : text, data: data as T }
}

export async function callTool<T = Json>(key: string, name: string, args: Json = {}): Promise<T> {
  return (await call<T>(key, name, args)).data
}

export type CliMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export const CLI_API = '/api/cli/v1'

export async function cliFetch(key: string, method: CliMethod, path: string, body?: Json, opts: CallOptions = {}): Promise<Response> {
  return reach(`${ORIGIN}${CLI_API}${path}`, {
    method,
    headers: { authorization: `Bearer ${key}`, accept: 'application/json', 'user-agent': USER_AGENT, ...(body ? { 'content-type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
  })
}

export async function cliApi<T = Json>(key: string, method: CliMethod, path: string, body?: Json, opts: CallOptions = {}): Promise<T> {
  const r = await cliFetch(key, method, path, body, opts)
  const data = (await r.json().catch(() => null)) as Json | null
  if (r.ok) return (data ?? {}) as T
  if (r.status === 401) throw new SignedOut(typeof data?.error_description === 'string' ? data.error_description : 'the key is no longer valid')
  const op = `${method} ${CLI_API}${path}`
  if (r.status >= 500) throw new ToolError({ op, status: r.status, code: 'unavailable', message: serverTrouble(r.status), data: data ?? {} })
  const code = typeof data?.code === 'string' ? data.code : typeof data?.error === 'string' && /^[a-z_]+$/.test(data.error) ? data.error : r.status === 404 ? 'not_found' : 'refused'
  const said = typeof data?.error_description === 'string' ? data.error_description : typeof data?.message === 'string' ? data.message : typeof data?.error === 'string' && data.error !== code ? data.error : `Sekura answered HTTP ${r.status}`
  throw new ToolError({ op, status: r.status, code, message: said, data: data ?? {}, link: typeof data?.link === 'string' ? data.link : undefined })
}

export const isMissingRoute = (e: unknown): boolean =>
  e instanceof ToolError && e.status === 404 && typeof e.data.code !== 'string' && e.code === 'not_found'

export type Account = {
  name?: string
  email?: string
  termsAccepted?: boolean
  termsUpdated?: boolean
  emailVerified?: boolean
  freeScanAvailable?: boolean
  freeScanDoor?: string
  installations?: number
  installationAccounts?: { installationId: number | string; account: string; type?: string }[]
  billing?: Json
  links?: { dashboard?: string; start?: string; settings?: string; scans?: string; installGithubApp?: string }
}

export type Repository = { fullName: string; private?: boolean; empty?: boolean }

export type Repositories = {
  installations: { account?: string; error?: string | null; repositories: Repository[]; truncated?: boolean }[]
  installUrl?: string
  needsSignIn?: boolean
  truncated?: boolean
}

export type PlanScan = { id: string; status: string; findingsCount?: number | null }

export type Plan = {
  id: string
  owner?: string
  name?: string
  /** 'once' or 'always': how the row is billed. */
  plan?: string
  /** The plan by tier id: 'once', 'free', 'always' (Weekly), 'pro' (More
   *  frequently), or a retired one. Absent from servers before 27 November 2026. */
  tier?: string
  status: string
  /** A monthly plan's schedule, with the server's own words for it ("on demand"). */
  schedule?: { description?: string } | null
  /** Set when the owner cancelled a monthly plan that runs to the end of its period. */
  canceledAt?: string | null
  currentPeriodEnd?: string | null
  selected?: boolean
  pendingFrom?: string | null
  nextRunAt?: string | null
  lastScan?: PlanScan | null
  lastScanAt?: string | null
  billing?: string
}

export type Plans = { plans: Plan[]; dashboard?: string; truncated?: boolean }

export type SavedCard = { brand: string; last4: string; masked: string; isDefault: boolean; id?: string }

export type Billing = { card?: { brand: string; last4: string } | null; cards?: SavedCard[]; paymentMethods?: string; hasCustomer?: boolean; settings?: string }

export type Schedule = {
  kind: 'daily' | 'weekly' | 'monthly'
  weekday?: number
  ordinal?: number
  minute: number
  tz: string
  everyDays?: number
  onDemand?: boolean
}

export type PaymentChoice = { savedCard: true | { card: string } } | { sharedPaymentToken: string }

export type PaymentOption = {
  method: 'shared_payment_token' | 'saved_card' | 'subscription' | 'checkout' | 'change_payment_method' | 'vercel' | 'github'
  label?: string
  card?: string
  brand?: string | null
  last4?: string | null
  masked?: string
  isDefault?: boolean
  link?: string
  payment?: PaymentChoice | null
}

export type Quote = Json & {
  text: string
  needsConfirmation?: boolean
  confirmOperation: string
  confirmArguments: Json
  nextStep?: string
  disclosure?: { version: string; text: string }
  repository?: string
  planId?: string
  price?: string
  amountCents?: number
  currency?: string
  payment?: Json & { method?: string }
  paymentOptions?: PaymentOption[]
  quoteId?: string
  quoteExpiresAt?: string
  expiresAt?: string
}

export type Started = Json & {
  started?: boolean
  free?: boolean
  owed?: boolean
  charged?: boolean
  amount?: number
  currency?: string
  scanId?: string | null
  planId?: string | null
  link?: string
}

export type PaymentRequired = Json & {
  checkoutUrl: string
  planId?: string | null
  amount?: number
  currency?: string
  repository?: string
  authorizationRecorded?: boolean
  fallback?: string
}

export const paymentRequiredOf = (e: unknown): PaymentRequired | null =>
  isToolError(e, 'payment_required') && typeof e.data.checkoutUrl === 'string' ? e.data as PaymentRequired : null

export type Scan = Json & {
  id: string
  status: string
  target_owner?: string
  target_repo?: string
  created_at?: string
  completed_at?: string | null
  findings_count?: number | null
  billing?: string | null
  cancel_deadline_at?: string | null
  report_retention_expires_at?: string | null
  link?: string
}

export type Scans = { scans: Scan[] }

export type ScanDetail = { scan: Scan; deliveries?: Json[]; reportAvailable?: boolean; link: string }

export type Finding = Json & { severity: string; title: string; location?: string | null; description?: string | null }

export type Findings = {
  scanId: string
  total: number
  counts: Record<string, number>
  findings: Finding[]
  truncated?: boolean
  source?: string | null
  reportLink?: string
}

export type ReportLink = { scanId: string; link: string; expiresAt?: string | null; requiresSignIn?: boolean }

export type CancelPreview = Quote & { scanId?: string; status?: string; cancelDeadlineAt?: string | null; certain?: boolean }

export type Cancelled = Json & { cancelled?: boolean; outcome?: string; certain?: boolean; scanId?: string; link?: string; alreadyRequested?: boolean }

export type PlanRef = { planId: string; repository?: undefined } | { repository: string; planId?: undefined }

export const getAccount = (key: string) => callTool<Account>(key, 'getAccount')
export const getPlans = (key: string) => callTool<Plans>(key, 'getPlans')
export const getBilling = (key: string) => callTool<Billing>(key, 'getBilling')

export async function listRepositories(key: string, opts: { refresh?: boolean } = {}): Promise<Repositories> {
  if (!opts.refresh) return callTool<Repositories>(key, 'listRepositories')
  try { return await callTool<Repositories>(key, 'listRepositories', { refresh: true }) } catch (e) {
    if (!isToolError(e, 'invalid_input')) throw e
    return callTool<Repositories>(key, 'listRepositories')
  }
}

export const tools = {
  getAccount: (key: string) => call<Account>(key, 'getAccount'),
  listRepositories: (key: string) => call<Repositories>(key, 'listRepositories'),
  getPlans: (key: string) => call<Plans>(key, 'getPlans'),
  getBilling: (key: string) => call<Billing>(key, 'getBilling'),
  listScans: (key: string, args: { limit?: number } = {}) => call<Scans>(key, 'listScans', args),
  getScan: (key: string, args: { scanId: string }) => call<ScanDetail>(key, 'getScan', args),
  getScanFindings: (key: string, args: { scanId: string; limit?: number }) => call<Findings>(key, 'getScanFindings', args),
  getReportLink: (key: string, args: { scanId: string }) => call<ReportLink>(key, 'getReportLink', args),
  quoteScan: (key: string, args: { repository: string }) => call<Quote>(key, 'quoteScan', args),
  startScan: (key: string, args: { repository: string; disclosureVersion: string; amountCents?: number; payment?: PaymentChoice }) => call<Started>(key, 'startScan', args),
  previewCancelScan: (key: string, args: { scanId: string }) => call<CancelPreview>(key, 'previewCancelScan', args),
  cancelScan: (key: string, args: { scanId: string }) => call<Cancelled>(key, 'cancelScan', args),
  quoteAlways: (key: string, args: { repository: string; schedule: Schedule; tier?: string }) => call<Quote>(key, 'quoteAlways', args),
  startAlways: (key: string, args: { repository: string; schedule: Schedule; tier?: string; disclosureVersion: string; amountCents?: number; payment?: PaymentChoice; quoteId?: string }) => call<Started>(key, 'startAlways', args),
  quoteSchedule: (key: string, args: PlanRef & { schedule: Schedule }) => call<Quote>(key, 'quoteSchedule', args),
  updateSchedule: (key: string, args: PlanRef & { schedule: Schedule; quoteId?: string }) => call<Json>(key, 'updateSchedule', args),
  quotePlanChange: (key: string, args: PlanRef & { tier: string; schedule?: Schedule }) => call<Quote>(key, 'quotePlanChange', args),
  changePlan: (key: string, args: PlanRef & { tier: string; schedule?: Schedule; amountCents: number; quoteId?: string }) => call<Json>(key, 'changePlan', args),
  quoteRunNow: (key: string, args: { repository: string }) => call<Quote>(key, 'quoteRunNow', args),
  runNow: (key: string, args: { repository: string; quoteId?: string }) => call<Started>(key, 'runNow', args),
  previewCancelPlan: (key: string, args: PlanRef) => call<CancelPreview>(key, 'previewCancelPlan', args),
  cancelPlan: (key: string, args: PlanRef) => call<Cancelled>(key, 'cancelPlan', args),
} as const

export type ToolName = keyof typeof tools
