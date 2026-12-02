import { Command } from 'commander'
import { bareScanId, tools, type Scan } from '../api.js'
import { Exit, EXIT } from '../exit.js'
import { requireKey } from '../flow.js'
import { dot, printTable, say, type Column } from '../ui.js'
import { ready } from './shared.js'

export type ScansOptions = { limit?: string | number; json?: boolean }

const day = (iso: string | null | undefined): string => (iso ? iso.replace('T', ' ').slice(0, 16) : '')

const COLUMNS: Column<Scan>[] = [
  { header: 'SCAN ID', value: (s) => bareScanId(s.id) },
  { header: 'REPOSITORY', value: (s) => (s.target_owner && s.target_repo ? `${s.target_owner}/${s.target_repo}` : '') },
  { header: 'STATUS', value: (s) => s.status },
  { header: 'FINDINGS', value: (s) => (s.status === 'done' ? s.findings_count ?? 0 : ''), align: 'right' },
  { header: 'STARTED (UTC)', value: (s) => day(s.created_at) },
]

export async function runScans(opts: ScansOptions = {}): Promise<void> {
  const key = requireKey()
  const limit = opts.limit === undefined ? 10 : Number(opts.limit)
  if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new Exit(EXIT.error, '--limit takes a whole number from 1 to 20.')
  const { data } = await ready(() => tools.listScans(key, { limit }))
  const scans = data.scans ?? []
  if (!scans.length && !opts.json) { say(`${dot} No scans yet. To start one: npx sekura@latest scan owner/repo`); return }
  printTable(scans, COLUMNS, { json: opts.json, data })
}

export const scansCommand = new Command('scans')
  .description('List your most recent scans, newest first.')
  .option('--limit <n>', 'how many, 1 to 20', '10')
  .option('--json', 'print the list as JSON on stdout')
  .action(async (opts: ScansOptions) => { await runScans(opts) })
