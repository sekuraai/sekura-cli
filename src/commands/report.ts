import { Command } from 'commander'
import { requireKey } from '../flow.js'
import { bareScanId } from '../api.js'
import { pathToFileURL } from 'node:url'
import { NOT_OPENED, SEKURA_HOSTS, openLink, openTrusted } from '../open.js'
import { dot, printJson, say, tick } from '../ui.js'
import { fetchReport, ready, saySaved } from './shared.js'

export type ReportOptions = { output?: string; json?: boolean; browser?: boolean; open?: boolean }

export async function runReport(given: string, opts: ReportOptions = {}): Promise<void> {
  const key = requireKey()
  const scanId = bareScanId(given)
  const saved = await ready(() => fetchReport(key, scanId, opts.output))
  if (opts.json) printJson(saved)
  else saySaved(saved)
  if (saved.kind === 'saved') {
    if (opts.open && openLink(pathToFileURL(saved.path).href, { browser: opts.browser }).opened && !opts.json) say(`${tick} Opened it in your browser.`)
    return
  }
  if (opts.json) return
  const opened = openTrusted(saved.link, SEKURA_HOSTS, { browser: opts.browser })
  if (opened.opened) say(`${tick} Opened it in your browser.`)
  else if (opened.why === 'untrusted') say(`${dot} ${NOT_OPENED} ${saved.link}`)
  if (saved.expiresAt) say(`${dot} The report is kept until ${saved.expiresAt}.`)
}

export const reportCommand = new Command('report')
  .description('Save a finished scan\'s report, with the proof for each finding, to a file.')
  .argument('<scan-id>', 'the scan id, from sekura scans')
  .option('-o, --output <file>', 'where to save it; the default is sekura-report-<scan-id>.html in this folder')
  .option('--open', 'open the saved report in your browser')
  .option('--json', 'print where it was saved as JSON on stdout')
  .option('--no-browser', 'print links instead of opening them')
  .action(async (id: string, opts: ReportOptions) => { await runReport(id, opts) })
