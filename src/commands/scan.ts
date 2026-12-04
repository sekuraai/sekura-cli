import { Command } from 'commander'
import { bareScanId, call, tools, type Cancelled, type Json } from '../api.js'
import { confirmQuote, requireKey, scanFinished, startWithPayment, watchScan } from '../flow.js'
import { EXIT, Exit } from '../exit.js'
import { dot, printJson, say } from '../ui.js'
import { afterStart, merged, ready, stoppedWatching, resolveRepository, sayFindings, sayScan, sayText, withQuoteOptions, withoutConfirm, type QuoteOptions } from './shared.js'

export type ScanOptions = QuoteOptions & {
  watch?: boolean; report?: boolean; output?: string; cwd?: string; intervalMs?: number; timeoutMs?: number
  /** The quote the first-scan step already fetched, so it is not fetched twice. */
  fetched?: Awaited<ReturnType<typeof tools.quoteScan>>
  /** The first-scan step printed the code sentence above its question. */
  freeShown?: boolean
}

export async function runScan(repo: string | undefined, opts: ScanOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const args = { repository }
  await ready(async () => {
    const agreed = await confirmQuote({
      op: 'quoteScan',
      args,
      fetch: () => opts.fetched ? Promise.resolve(opts.fetched) : tools.quoteScan(key, args),
      flags: opts,
      command: `npx sekura@latest scan ${repository}`,
      question: `Do you agree, and start the scan of ${repository}?`,
      sayQuote: (text) => sayText(text, repository, { freeShown: opts.freeShown }),
    })
    if (agreed.kind !== 'agreed') return
    const outcome = await startWithPayment(key, agreed.confirmOperation, agreed.confirmArguments, { quoteId: agreed.quoteId, browser: opts.browser })
    await afterStart(key, outcome, { what: `The scan of ${repository}`, repository, watch: opts.watch, report: opts.report, output: opts.output, json: opts.json, intervalMs: opts.intervalMs, timeoutMs: opts.timeoutMs })
  }, { repository })
}

export type ShowOptions = { watch?: boolean; json?: boolean; findings?: boolean; intervalMs?: number; timeoutMs?: number }

export async function runScanShow(given: string, opts: ShowOptions = {}): Promise<void> {
  const key = requireKey()
  const scanId = bareScanId(given)
  let detail = (await ready(() => tools.getScan(key, { scanId }))).data
  if (opts.watch && !scanFinished(detail.scan.status)) {
    const w = await watchScan(key, scanId, {
      ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
      ...(opts.intervalMs ? { intervalMs: opts.intervalMs } : {}),
      onStatus: (status) => { if (!scanFinished(status) && !opts.json && !process.stderr.isTTY) say(`${dot} ${status}`) },
    })
    if (w.detail) detail = w.detail
    if (w.result !== 'done') {
      if (opts.json) printJson(detail)
      throw new Exit(EXIT.stoppedWaiting, stoppedWatching(w.result, scanId), { scanId, status: w.status })
    }
  }
  if (opts.json) { printJson(detail); return }
  sayScan(detail)
  if (detail.scan.status === 'done' && opts.findings !== false) {
    sayFindings((await tools.getScanFindings(key, { scanId, limit: 10 })).data, 10)
    say(`${dot} The full report: npx sekura@latest report ${scanId}`)
  }
}

export async function runScanCancel(given: string, opts: QuoteOptions = {}): Promise<void> {
  const key = requireKey()
  const scanId = bareScanId(given)
  const args = { scanId }
  await ready(async () => {
    const agreed = await confirmQuote({
      op: 'previewCancelScan',
      args,
      fetch: () => tools.previewCancelScan(key, args),
      flags: opts,
      command: `npx sekura@latest scan cancel ${scanId}`,
      question: 'Cancel this scan?',
      sayQuote: (text) => sayText(text),
      nothing: 'Nothing was cancelled.',
    })
    if (agreed.kind !== 'agreed') return
    const reply = await call<Cancelled>(key, agreed.confirmOperation, withoutConfirm(agreed.confirmArguments as Json))
    if (opts.json) printJson(reply.data)
    else sayText(reply.text)
  })
}

const show = new Command('show')
  .description('Show one scan: its status and, when it is done, its findings by severity.')
  .argument('<scan-id>', 'the scan id, from sekura scans')
  .option('--watch', 'keep watching until the scan finishes (Enter stops watching; the scan carries on)')
  .option('--no-findings', 'leave the findings out')
  .option('--json', 'print the scan as JSON on stdout')
  .action(async (id: string, _o: unknown, cmd: Command) => {
    const o = merged<ShowOptions>(cmd)
    await runScanShow(id, { ...o, watch: cmd.opts().watch === true || cmd.parent?.opts().watch === true })
  })

const cancel = withQuoteOptions(new Command('cancel')
  .description('Cancel a scan inside its cancel window: shows what cancelling does, then asks.')
  .argument('<scan-id>', 'the scan id, from sekura scans'))
  .action(async (id: string, _o: unknown, cmd: Command) => { await runScanCancel(id, merged<QuoteOptions>(cmd)) })

export const scanCommand = withQuoteOptions(new Command('scan')
  .description('Scan a repository: shows the quote with the authorization wording and the price, asks, starts, then watches the scan and saves the report.')
  .argument('[repo]', 'owner/repo; the default is your saved repository, then this folder\'s GitHub remote'))
  .option('--watch', 'watch the scan until it finishes (the default in a terminal)')
  .option('--no-watch', 'start the scan and return at once')
  .option('--no-report', 'do not save the report when the scan finishes')
  .option('-o, --output <file>', 'where to save the report')
  .addCommand(show)
  .addCommand(cancel)
  .action(async (repo: string | undefined, opts: ScanOptions) => { await runScan(repo, opts) })
