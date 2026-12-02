import { Command } from 'commander'
import { bareScanId, tools, type Finding } from '../api.js'
import { Exit, EXIT } from '../exit.js'
import { requireKey } from '../flow.js'
import { dot, print, printJson, say, tick } from '../ui.js'
import { ready, severityWords } from './shared.js'

export type FindingsOptions = { limit?: string | number; json?: boolean }

const line = (f: Finding, i: number): string[] => {
  const head = `${i + 1}. [${f.severity}] ${f.title}${f.location ? ` — ${f.location}` : ''}`
  return f.description && f.description !== f.title ? [head, `   ${f.description}`] : [head]
}

export async function runFindings(given: string, opts: FindingsOptions = {}): Promise<void> {
  const key = requireKey()
  const scanId = bareScanId(given)
  const limit = opts.limit === undefined ? 20 : Number(opts.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Exit(EXIT.error, '--limit takes a whole number from 1 to 50.')
  const { data } = await ready(() => tools.getScanFindings(key, { scanId, limit }))
  if (opts.json) { printJson(data); return }
  const id = bareScanId(data.scanId ?? scanId)
  if (!data.total) { say(`${tick} Scan ${id} has no findings.`); return }
  say(`${tick} Scan ${id}: ${data.total} ${data.total === 1 ? 'finding' : 'findings'} (${severityWords(data.counts)})`)
  data.findings.forEach((f, i) => { for (const l of line(f, i)) print(l) })
  if (data.total > data.findings.length) say(`${dot} The ${data.findings.length} most severe are shown. The report has all ${data.total}, with the proof for each: npx sekura@latest report ${id}`)
  else say(`${dot} The report has the proof for each: npx sekura@latest report ${id}`)
}

export const findingsCommand = new Command('findings')
  .description('Show a finished scan\'s findings, most severe first.')
  .argument('<scan-id>', 'the scan id, from sekura scans')
  .option('--limit <n>', 'how many findings, 1 to 50', '20')
  .option('--json', 'print the findings as JSON on stdout')
  .action(async (id: string, opts: FindingsOptions) => { await runFindings(id, opts) })
