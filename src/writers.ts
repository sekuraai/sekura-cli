// Writing one `sekura` entry into a tool's configuration, and taking it out
// again, without touching anything else in the file.
//
// A JSON file is parsed, the entry set under its key, and the file written
// back with the indent it had. A file that does not parse is never rewritten:
// Zed's settings.json and OpenCode's opencode.jsonc may carry comments, and a
// rewrite that dropped them would cost the person their own configuration to
// save them a copy-paste. Such a file is reported with the lines to add by
// hand. A TOML file (Codex) is edited as text: the table is appended when
// absent, replaced when present, and the rest of the file is left byte for
// byte. So is a YAML file (Goose): the one entry under its top-level key,
// at the indent the file already uses; Goose rewrites the file itself, so
// whether the entry is there is read from its fields, not its text.

import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { dirname } from 'node:path'
import { spawnSync } from 'node:child_process'
import { platform } from 'node:os'
import { ENDPOINT, PENDING_KEY, SERVER_NAME, pathOf, type Target } from './catalogue.js'
import { redactAll } from './auth.js'

export const SECRET_MODE = 0o600

export function writeConfig(path: string, text: string, secret: boolean): void {
  const real = existsSync(path) ? realpathSync(path) : path
  mkdirSync(dirname(real), { recursive: true })
  const before = existsSync(real) ? statSync(real).mode & 0o777 : null
  const mode = secret ? SECRET_MODE : before
  const temp = `${real}.sekura-${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  try {
    writeFileSync(temp, text, { mode: mode ?? 0o666, flag: 'wx' })
    if (mode !== null) chmodSync(temp, mode)
    renameSync(temp, real)
  } catch {
    rmSync(temp, { force: true })
    writeFileSync(real, text, mode === null ? {} : { mode })
    if (mode !== null) try { chmodSync(real, mode) } catch {}
  }
}

export type Outcome =
  | { status: 'written' | 'unchanged' | 'removed' | 'absent' | 'ran'; where: string }
  | { status: 'by-hand'; where: string; why: string; snippet: string }
  | { status: 'failed'; where: string; why: string }

// What is shown never carries a key: the review, the lines to add by hand
// and a failed command all print it as sek_live_…abcd. Lines to add by hand
// say where the whole key is kept instead.
const describeJson = (t: Extract<Target, { kind: 'json' }>) => redactAll(JSON.stringify({ [t.key]: { [SERVER_NAME]: t.entry } }, null, 2))

/** The key a target sends, if any. */
const keyOf = (t: Target): string | null => /Bearer (sek_[a-z]+_[A-Za-z0-9]+)/.exec(JSON.stringify(t))?.[1] ?? null

/** What applying the target would do, for the review before any write. */
export function describe(t: Target, dryRun = false): string {
  return redactAll(describeRaw(t, dryRun))
}

function describeRaw(t: Target, dryRun: boolean): string {
  const verb = dryRun ? 'would ' : ''
  switch (t.kind) {
    case 'json': {
      const r = readJson(t.path)
      if ('invalid' in r) return `by hand: ${t.path} is not rewritten because ${r.invalid}; you will be shown the lines to add`
      return `${verb}write ${t.path}: ${t.key}.${SERVER_NAME} = ${JSON.stringify(t.entry)}`
    }
    case 'toml': return `${verb}write ${t.path}: [${t.table}] ${t.lines.join('; ')}`
    case 'yaml': return `${verb}write ${t.path}: ${t.key}.${SERVER_NAME} (${t.lines.slice(0, 4).join(', ')})`
    case 'command': return `${verb}run ${t.bin} ${t.add.join(' ')}`
    case 'link': return `by hand: ${t.note} ${t.href}`
  }
}

function detectIndent(text: string): string | number {
  const m = /\n([ \t]+)"/.exec(text)
  return m ? m[1] : 2
}

function readJson(path: string): { data: Record<string, unknown>; indent: string | number; trailingNewline: boolean } | { invalid: string } {
  if (!existsSync(path)) return { data: {}, indent: 2, trailingNewline: true }
  const text = readFileSync(path, 'utf8')
  if (!text.trim()) return { data: {}, indent: 2, trailingNewline: true }
  try {
    const data = JSON.parse(text)
    if (!data || typeof data !== 'object' || Array.isArray(data)) return { invalid: 'its top level is not an object' }
    return { data, indent: detectIndent(text), trailingNewline: text.endsWith('\n') }
  } catch {
    return { invalid: 'it is not plain JSON (comments or trailing commas, which this tool allows and this installer will not rewrite)' }
  }
}

export function applyJson(t: Extract<Target, { kind: 'json' }>): Outcome {
  const r = readJson(t.path)
  if ('invalid' in r) return { status: 'by-hand', where: t.path, why: r.invalid, snippet: describeJson(t) }
  const servers = (r.data[t.key] && typeof r.data[t.key] === 'object' ? r.data[t.key] : {}) as Record<string, unknown>
  const current = servers[SERVER_NAME]
  if (current && JSON.stringify(current) === JSON.stringify(t.entry)) return { status: 'unchanged', where: t.path }
  servers[SERVER_NAME] = t.entry
  r.data[t.key] = servers
  writeConfig(t.path, JSON.stringify(r.data, null, r.indent) + (r.trailingNewline ? '\n' : ''), !!keyOf(t))
  return { status: 'written', where: t.path }
}

export function removeJson(t: Extract<Target, { kind: 'json' }>): Outcome {
  const r = readJson(t.path)
  if ('invalid' in r) return { status: 'by-hand', where: t.path, why: r.invalid, snippet: `remove ${t.key}.${SERVER_NAME}` }
  const servers = r.data[t.key] as Record<string, unknown> | undefined
  if (!servers || !(SERVER_NAME in servers)) return { status: 'absent', where: t.path }
  delete servers[SERVER_NAME]
  writeConfig(t.path, JSON.stringify(r.data, null, r.indent) + (r.trailingNewline ? '\n' : ''), false)
  return { status: 'removed', where: t.path }
}

/** Does this JSON file carry our entry as it should be? */
export function hasJson(t: Extract<Target, { kind: 'json' }>): boolean | 'unreadable' {
  const r = readJson(t.path)
  if ('invalid' in r) return 'unreadable'
  const servers = r.data[t.key] as Record<string, unknown> | undefined
  return !!servers && JSON.stringify(servers[SERVER_NAME]) === JSON.stringify(t.entry)
}

// ── TOML, as text ───────────────────────────────────────────────────────────

const tomlBlock = (t: Extract<Target, { kind: 'toml' }>) => `[${t.table}]\n${t.lines.join('\n')}\n`

/** The span of `[table]` up to the next header or the end, or null. */
function tomlSpan(text: string, table: string): [number, number] | null {
  const header = new RegExp(`^\\[${table.replace(/\./g, '\\.')}\\]\\s*$`, 'm')
  const m = header.exec(text)
  if (!m) return null
  const rest = text.slice(m.index + m[0].length)
  const next = /^\s*\[/m.exec(rest)
  return [m.index, next ? m.index + m[0].length + next.index : text.length]
}

export function applyToml(t: Extract<Target, { kind: 'toml' }>): Outcome {
  const text = existsSync(t.path) ? readFileSync(t.path, 'utf8') : ''
  const block = tomlBlock(t)
  const span = tomlSpan(text, t.table)
  if (span) {
    const current = text.slice(span[0], span[1]).trim()
    if (current === block.trim()) return { status: 'unchanged', where: t.path }
    const out = text.slice(0, span[0]) + block + (text.slice(span[1]).startsWith('\n') ? '' : '\n') + text.slice(span[1])
    writeConfig(t.path, out, !!keyOf(t))
    return { status: 'written', where: t.path }
  }
  const sep = !text ? '' : text.endsWith('\n\n') ? '' : text.endsWith('\n') ? '\n' : '\n\n'
  writeConfig(t.path, text + sep + block, !!keyOf(t))
  return { status: 'written', where: t.path }
}

export function removeToml(t: Extract<Target, { kind: 'toml' }>): Outcome {
  if (!existsSync(t.path)) return { status: 'absent', where: t.path }
  const text = readFileSync(t.path, 'utf8')
  const span = tomlSpan(text, t.table)
  if (!span) return { status: 'absent', where: t.path }
  writeConfig(t.path, (text.slice(0, span[0]) + text.slice(span[1])).replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n'), false)
  return { status: 'removed', where: t.path }
}

export function hasToml(t: Extract<Target, { kind: 'toml' }>): boolean {
  if (!existsSync(t.path)) return false
  const text = readFileSync(t.path, 'utf8')
  const span = tomlSpan(text, t.table)
  return !!span && text.slice(span[0], span[1]).trim() === tomlBlock(t).trim()
}

// ── YAML, as text ───────────────────────────────────────────────────────────

type YamlTarget = Extract<Target, { kind: 'yaml' }>

const yamlBlock = (t: YamlTarget, indent: string) =>
  `${indent}${SERVER_NAME}:\n` + t.lines.map((l) => `${indent}${indent}${l}\n`).join('')

const leading = (line: string) => /^[ ]*/.exec(line)![0]
const blank = (line: string) => !line.trim() || /^\s*#/.test(line)

/** Where `key:` and our entry under it sit, line by line. `inline` is a key
 *  whose value is on its own line (`extensions: {}`), which is not edited. */
function yamlLayout(lines: string[], key: string) {
  const head = lines.findIndex((l) => l.startsWith(`${key}:`))
  if (head < 0) return { missing: true as const }
  if (!/^[^:]+:[ \t]*(#.*)?$/.test(lines[head])) return { head, inline: true as const }
  let end = head + 1
  while (end < lines.length && (blank(lines[end]) ? !/^#/.test(lines[end]) : /^\s/.test(lines[end]))) end++
  while (end > head + 1 && !lines[end - 1].trim()) end--
  const first = lines.slice(head + 1, end).find((l) => !blank(l))
  const indent = first ? leading(first) : '  '
  const start = lines.findIndex((l, i) => i > head && i < end && l.replace(/\s+$/, '') === `${indent}${SERVER_NAME}:`)
  let stop = start + 1
  if (start >= 0) while (stop < end && (blank(lines[stop]) || leading(lines[stop]).length > indent.length)) stop++
  while (start >= 0 && stop > start + 1 && !lines[stop - 1].trim()) stop--
  return { head, end, indent, entry: start >= 0 ? [start, stop] as const : null }
}

const unquote = (v: string) => v.replace(/\s+#.*$/, '').trim().replace(/^(['"])(.*)\1$/, '$2')

/** Our entry's own fields as they stand, whatever order or quoting Goose gave them. */
function yamlFields(lines: string[]): Record<string, string> {
  const own = lines.find((l) => !blank(l))
  const depth = own ? leading(own).length : 0
  const out: Record<string, string> = {}
  for (const l of lines) {
    const m = /^( *)([A-Za-z_]+):(.*)$/.exec(l)
    if (m && m[1].length === depth) out[m[2]] = unquote(m[3])
  }
  return out
}

function yamlOk(t: YamlTarget, entry: string[]): boolean {
  const f = yamlFields(entry)
  const want = yamlFields(t.lines)
  // Goose may rewrite the header mapping in its own layout, so a key is
  // looked for in the entry's text, not in one field's spelling.
  const key = keyOf(t)
  return f.type === want.type && f.uri === ENDPOINT && f.enabled === 'true' && (!key || entry.join('\n').includes(key))
}

const splitLines = (text: string) => text.replace(/\n$/, '').split('\n')

export function applyYaml(t: YamlTarget): Outcome {
  const text = existsSync(t.path) ? readFileSync(t.path, 'utf8') : ''
  if (/\t/.test(text.split('\n').filter((l) => /^\s/.test(l)).join(''))) {
    return { status: 'by-hand', where: t.path, why: 'it is indented with tabs, which this installer will not rewrite', snippet: redactAll(`${t.key}:\n${yamlBlock(t, '  ')}`) }
  }
  const lines = text ? splitLines(text) : []
  const at = yamlLayout(lines, t.key)
  if ('inline' in at) {
    return { status: 'by-hand', where: t.path, why: `its ${t.key} is written on one line, which this installer will not rewrite`, snippet: redactAll(`${t.key}:\n${yamlBlock(t, '  ')}`) }
  }
  let out: string[]
  if ('missing' in at) {
    const sep = !text ? [] : lines[lines.length - 1].trim() ? [''] : []
    out = [...lines, ...sep, `${t.key}:`, ...splitLines(yamlBlock(t, '  '))]
  } else if (at.entry) {
    const [a, b] = at.entry
    if (yamlOk(t, lines.slice(a + 1, b))) return { status: 'unchanged', where: t.path }
    out = [...lines.slice(0, a), ...splitLines(yamlBlock(t, at.indent)), ...lines.slice(b)]
  } else {
    out = [...lines.slice(0, at.end), ...splitLines(yamlBlock(t, at.indent)), ...lines.slice(at.end)]
  }
  writeConfig(t.path, out.join('\n') + '\n', !!keyOf(t))
  return { status: 'written', where: t.path }
}

export function removeYaml(t: YamlTarget): Outcome {
  if (!existsSync(t.path)) return { status: 'absent', where: t.path }
  const lines = splitLines(readFileSync(t.path, 'utf8'))
  const at = yamlLayout(lines, t.key)
  if (!('entry' in at) || !at.entry) return { status: 'absent', where: t.path }
  const [a, b] = at.entry
  const out = [...lines.slice(0, a), ...lines.slice(b)]
  // A mapping left with nothing under it reads as null, which Goose refuses.
  const rest = [...lines.slice(at.head + 1, a), ...lines.slice(b, at.end)]
  if (!rest.some((l) => !blank(l))) out[at.head] = `${t.key}: {}`
  writeConfig(t.path, out.join('\n') + '\n', false)
  return { status: 'removed', where: t.path }
}

export function hasYaml(t: YamlTarget): boolean {
  if (!existsSync(t.path)) return false
  const lines = splitLines(readFileSync(t.path, 'utf8'))
  const at = yamlLayout(lines, t.key)
  return 'entry' in at && !!at.entry && yamlOk(t, lines.slice(at.entry[0] + 1, at.entry[1]))
}

// ── commands ────────────────────────────────────────────────────────────────

/** A read-only question (get, list) is given a time limit: a tool that
 *  stopped to ask something on a closed stdin would hang `status` forever. */
type Ran = { status: number | null; stdout: string; stderr: string; error?: Error }

function spawn(bin: string, args: string[], timeout?: number): Ran {
  const options = { encoding: 'utf8' as const, stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'], ...(timeout ? { timeout } : {}) }
  const shim = platform() === 'win32' ? batchShimOf(bin) : null
  if (!shim) return spawnSync(bin, args, options)
  const line = batchCommandLine(shim, args)
  if (line === null) return { status: null, stdout: '', stderr: '', error: new Error(`${bin} cannot be run with these arguments on Windows`) }
  return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/v:off', '/s', '/c', line], { ...options, windowsVerbatimArguments: true, windowsHide: true })
}

const BATCH_SHIM = /\.(cmd|bat)$/i

export function batchShimOf(bin: string): string | null {
  const found = pathOf(bin)
  return found && BATCH_SHIM.test(found) ? found : null
}

const UNSAFE_IN_CMD = /["%\r\n\0]/

const cmdQuoted = (word: string): string => `"${word.replace(/(\\+)$/, '$1$1')}"`

export function batchCommandLine(shim: string, args: string[]): string | null {
  const words = [shim, ...args]
  if (words.some((w) => UNSAFE_IN_CMD.test(w))) return null
  return `"${words.map(cmdQuoted).join(' ')}"`
}

export function runCommand(bin: string, args: string[]): Outcome {
  const r = spawn(bin, args)
  const where = redactAll(`${bin} ${args.join(' ')}`)
  if (r.error) return { status: 'failed', where, why: r.error.message }
  if (r.status !== 0) return { status: 'failed', where, why: redactAll((r.stderr || r.stdout || `exit ${r.status}`).trim().split('\n').slice(-3).join(' ')) }
  return { status: 'ran', where }
}

const ASK_MS = 15_000
const URLS = /\bhttps?:\/\/[^\s"'<>()\[\],|]+/g
const bare = (u: string) => u.replace(/[.,;:]+$/, '').replace(/\/$/, '')
const isOurs = (u: string) => bare(u) === bare(ENDPOINT)
/** The lines that name our entry. URLs are taken out first, so a line for
 *  another server at a sekura.ai address is not read as ours. */
const ourLines = (out: string) => out.split(/\r?\n/).filter((l) => new RegExp(`(^|[^\\w-])${SERVER_NAME}([^\\w-]|$)`, 'i').test(l.replace(URLS, ' ')))

/** What the tool's own list says, or null when it could not be asked: the
 *  binary is missing, it failed, or it printed its help instead (an older
 *  version without `mcp list`). */
function listed(t: Extract<Target, { kind: 'command' }>): { out: string; lines: string[] } | null {
  if (!t.list) return null
  const r = spawn(t.bin, t.list, ASK_MS)
  if (r.error || r.status !== 0) return null
  const out = `${r.stdout ?? ''}\n${r.stderr ?? ''}`
  const lines = ourLines(out)
  if (!lines.length && /\b(usage|unknown command|unrecognized|invalid command)\b/i.test(out)) return null
  return { out, lines }
}

/** Whether the tool's list has our entry at our address. A line with our
 *  name and another address is an entry pointing elsewhere: not connected. */
function listHas(t: Extract<Target, { kind: 'command' }>): boolean | 'unknown' {
  const l = listed(t)
  if (!l) return 'unknown'
  if (!l.lines.length) return false
  if (l.lines.some((x) => (x.match(URLS) ?? []).some(isOurs))) return true
  if (l.lines.some((x) => (x.match(URLS) ?? []).length)) return false
  // A layout with the address on its own line (one field per line).
  return (l.out.match(URLS) ?? []).some(isOurs) ? true : 'unknown'
}

/** Whether the tool's own list shows our entry signed in with OAuth (Codex
 *  prints an Auth column: "OAuth" once `codex mcp login` has run, "Not
 *  logged in" before). Every `mcp login` mints a new key on Sekura that
 *  nothing revokes, so one that has already happened is not repeated. */
export function signedInByTool(t: Target): boolean {
  if (t.kind !== 'command') return false
  const l = listed(t)
  return !!l && l.lines.some((x) => (x.match(URLS) ?? []).some(isOurs) && /\bOAuth\b/.test(x) && !/\bnot\b/i.test(x))
}

/** Whether one of a tool's own JSON files has our entry at our address
 *  (mcpServers.sekura). Its list is not asked: it shows servers the tool
 *  imports from other tools' files too. A file that cannot be read as JSON
 *  leaves it unknown. */
function ownHas(paths: string[]): boolean | 'unknown' {
  let unknown = false
  for (const path of paths) {
    if (!existsSync(path)) continue
    let data: unknown
    try { data = JSON.parse(readFileSync(path, 'utf8')) } catch { unknown = true; continue }
    const entry = (data as { mcpServers?: Record<string, unknown> } | null)?.mcpServers?.[SERVER_NAME]
    if (entry && (JSON.stringify(entry).match(URLS) ?? []).some(isOurs)) return true
  }
  return unknown ? 'unknown' : false
}

/** Whether the tool's own command lists our entry at our address, and with
 *  our key when the entry carries one. A tool that does not print its
 *  headers reads as not having it, and the entry is written again. */
function commandHas(t: Extract<Target, { kind: 'command' }>): boolean | 'unknown' {
  if (t.own) return ownHas(t.own)
  if (!t.get) return listHas(t)
  const r = spawn(t.bin, t.get, ASK_MS)
  if (r.error) return 'unknown'
  const key = keyOf(t)
  return r.status === 0 && `${r.stdout}`.includes(ENDPOINT) && (!key || `${r.stdout}`.includes(key))
}

/** The ways a tool says the name is taken. Factory Droid's is "To overwrite
 *  this configuration, please first remove the existing server with: /mcp
 *  remove sekura", which has no "already exists" in it, so until 0.4.2 a
 *  rerun with a new address left Droid on the old one. */
const TAKEN = /already exists|already configured|remove the existing|to overwrite/i

/** Adds the entry. A tool that refuses because the name is taken is asked
 *  what it holds: our address is "already there"; anything else is removed
 *  and added again, the way a JSON entry pointing elsewhere is corrected on
 *  rerun. When the tool will not remove it, the person is shown the exact
 *  commands to run. */
export function applyCommand(t: Extract<Target, { kind: 'command' }>): Outcome {
  const r = runCommand(t.bin, t.add)
  if (r.status !== 'failed' || !TAKEN.test(r.why)) return r
  const asked = t.get ?? t.list
  if (asked && commandHas(t) === true) return { status: 'unchanged', where: `${t.bin} ${asked.join(' ')}` }
  const out = runCommand(t.bin, t.remove)
  if (out.status !== 'failed') return runCommand(t.bin, t.add)
  // The tool's own way, when its refusal names one ("/mcp remove sekura").
  const own = /with:\s*(\S.*?)\s*$/i.exec(r.why)?.[1]
  return {
    status: 'by-hand',
    where: redactAll(`${t.bin} ${t.add.join(' ')}`),
    why: `${t.bin} already has a ${SERVER_NAME} entry and did not remove it (${out.why}). Remove it, then add it again:`,
    snippet: redactAll([`${t.bin} ${t.remove.join(' ')}${own ? `    (or, inside the tool: ${own})` : ''}`, `${t.bin} ${t.add.join(' ')}`].join('\n')),
  }
}

// ── one door for every kind ────────────────────────────────────────────

export function apply(t: Target): Outcome {
  // The plan shown before the sign-in stands in for the key; it is rebuilt
  // with the real one (or none) before anything is applied.
  if (JSON.stringify(t).includes(PENDING_KEY)) return { status: 'failed', where: describe(t), why: 'the key is not there yet; nothing was written' }
  switch (t.kind) {
    case 'json': return applyJson(t)
    case 'toml': return applyToml(t)
    case 'yaml': return applyYaml(t)
    case 'command': return applyCommand(t)
    case 'link': return { status: 'by-hand', where: t.href, why: t.note, snippet: '' }
  }
}

export function remove(t: Target): Outcome {
  switch (t.kind) {
    case 'json': return removeJson(t)
    case 'toml': return removeToml(t)
    case 'yaml': return removeYaml(t)
    case 'command': return removeCommand(t)
    case 'link': return { status: 'absent', where: t.href }
  }
}

/** A tool's own remove command, where "there was nothing of ours" is not a
 *  failure. Factory Droid answers 'Server "sekura" not found in configuration'
 *  and Devin 'not found in local project config', with a non-zero exit, so an
 *  uninstall on a computer where neither had Sekura showed two red crosses
 *  beside tools that said "nothing to remove" (Varsha's test v5, 30 November
 *  2026). */
const NOTHING_THERE = /\b(not found|no such (server|mcp)|does not exist|doesn't exist|not configured|no server named)\b/i
function removeCommand(t: Extract<Target, { kind: 'command' }>): Outcome {
  const r = runCommand(t.bin, t.remove)
  if (r.status === 'failed' && 'why' in r && NOTHING_THERE.test(r.why) && !/command not found|ENOENT/i.test(r.why)) return { status: 'absent', where: r.where }
  return r
}

/** Present, absent, or unknowable (a command's own store, or a file with comments). */
export function has(t: Target): boolean | 'unknown' {
  switch (t.kind) {
    case 'json': { const r = hasJson(t); return r === 'unreadable' ? 'unknown' : r }
    case 'toml': return hasToml(t)
    case 'yaml': return hasYaml(t)
    case 'command': return commandHas(t)
    case 'link': return 'unknown'
  }
}
