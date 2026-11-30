// Output goes to stderr, and stdout stays empty: the person may pipe it.
// Colour marks the steps, the answers and each line's state (Sudhir, 29
// November 2026: "use similar color distinctions to show users the different
// steps"). It is plain ANSI, no library, and only on a terminal: a log, a
// pipe, NO_COLOR or TERM=dumb gets the same words without it.

const COLOR = !!process.stderr.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb'
const paint = (open: string, close: string) => (s: string): string => (COLOR ? `\x1b[${open}m${s}\x1b[${close}m` : s)
export const c = {
  step: paint('1;35', '22;39'),
  rule: paint('35', '39'),
  accent: paint('36', '39'),
  ok: paint('32', '39'),
  warn: paint('33', '39'),
  bad: paint('31', '39'),
  dim: paint('2', '22'),
  bold: paint('1', '22'),
}

/** Visible width: ANSI colour codes take no room on screen. */
const visible = (s: string): number => s.replace(/\x1b\[[0-9;]*m/g, '').length

/**
 * A line wider than the terminal, wrapped by us so every continuation line
 * starts at the same indent as the first line's text (Sudhir, 29 November
 * 2026: "both lines start at the same indent"). The terminal's own wrap puts
 * the rest of the line at column 0. A bullet line ("· ", "✓ ", "⚠ ", "✗ ",
 * "○ ") continues under the text, not under the mark. One word longer than the
 * room (a long URL) keeps its own line rather than being cut.
 */
export function wrapLine(line: string, cols: number): string[] {
  if (visible(line) <= cols) return [line]
  const lead = /^(\s*)/.exec(line)![1]
  const rest = line.slice(lead.length)
  const mark = /^(?:\x1b\[[0-9;]*m)*[·✓⚠✗○](?:\x1b\[[0-9;]*m)* /.exec(rest)
  const indent = lead + (mark ? '  ' : '')
  const words = rest.split(' ')
  const out: string[] = []
  let cur = lead
  let started = false
  for (const w of words) {
    const add = started ? ` ${w}` : w
    if (started && visible(cur + add) > cols) { out.push(cur); cur = indent + w }
    else cur += add
    started = true
  }
  out.push(cur)
  return out
}

/**
 * The server every printed command must reach. A command printed while the
 * CLI talks to dev.sekura.ai read "npx sekura@latest scan owner/repo", and
 * copied as printed it ran against production (Varsha's test, 30 November
 * 2026, R1 and R3). catalogue.ts sets this once it knows the address; every
 * line that goes through say() or print() then carries the flag. The flag
 * goes straight after the package name, so it reaches every subcommand and
 * is never cut off by the sentence around it; the flag, not
 * SEKURA_ENDPOINT=…, because PowerShell rejects that form.
 */
let commandOrigin: string | null = null
export const setCommandOrigin = (origin: string | null): void => { commandOrigin = origin }
export const withEndpoint = (s: string): string =>
  commandOrigin ? s.replace(/npx sekura@latest(?! --endpoint)/g, `npx sekura@latest --endpoint ${commandOrigin}`) : s

/** True while a spinner line is on screen: a line said then clears it first,
 *  or the spinner's text and the new line ran together. */
let spinning = false

export const say = (s = ''): void => {
  const cols = process.stderr.isTTY ? process.stderr.columns || 0 : 0
  const text = withEndpoint(s)
  const lines = cols >= 40 ? text.split('\n').flatMap((l) => wrapLine(l, cols - 1)) : [text]
  process.stderr.write(`${spinning ? '\r\x1b[2K' : ''}${lines.join('\n')}\n`)
}

export const print = (s = ''): void => {
  const cols = process.stdout.isTTY ? process.stdout.columns || 0 : 0
  const text = withEndpoint(s)
  const lines = cols >= 40 ? text.split('\n').flatMap((l) => wrapLine(l, cols - 1)) : [text]
  process.stdout.write(lines.join('\n') + '\n')
}

/** A spinner line redraws in place with \r, so it must never wrap: cut to the width. */
const fitLine = (s: string): string => {
  const cols = process.stderr.columns || 0
  return cols >= 20 && s.length > cols - 1 ? `${s.slice(0, cols - 2)}…` : s
}

export const printJson = (data: unknown): void => { process.stdout.write(JSON.stringify(data, null, 2) + '\n') }

export const interactive = (): boolean => !!process.stdin.isTTY && !!process.stderr.isTTY

export type Column<T> = { header: string; value: (row: T) => string | number | null | undefined; align?: 'left' | 'right' }

export function table<T>(rows: T[], columns: Column<T>[]): string[] {
  const cells = rows.map((r) => columns.map((c) => { const v = c.value(r); return v === null || v === undefined ? '' : String(v) }))
  const widths = columns.map((c, i) => Math.max(c.header.length, ...cells.map((row) => row[i].length)))
  const line = (row: string[]) => row.map((cell, i) => (columns[i].align === 'right' ? cell.padStart(widths[i]) : cell.padEnd(widths[i]))).join('  ').trimEnd()
  return [line(columns.map((c) => c.header)), line(widths.map((w) => '-'.repeat(w))), ...cells.map(line)]
}

export function printTable<T>(rows: T[], columns: Column<T>[], opts: { json?: boolean; data?: unknown; indent?: string } = {}): void {
  if (opts.json) { printJson(opts.data ?? rows); return }
  for (const l of table(rows, columns)) print(`${opts.indent ?? ''}${l}`)
}

export const tick = `  ${c.ok('✓')}`
export const cross = `  ${c.bad('✗')}`
export const dot = `  ${c.dim('·')}`
export const warn = `  ${c.warn('⚠')}`

export function banner(opts: { login?: boolean } = {}): void {
  say()
  say(`  ${c.step('Sekura')}  ${c.dim('AI red team for your code')}`)
  say()
  say('  Sets up Sekura in your coding tools and gets your first scan ready.')
  say(opts.login === false
    ? '  Each tool asks you to sign in the first time it uses Sekura.'
    : '  You sign in once here; your tools use the same sign-in.')
  say(`  ${c.dim('Nothing is scanned or charged until you agree.')}`)
}

let stepNo = 0
/** A numbered step heading, coloured and underlined, as each stage starts. */
export function step(title: string): void {
  stepNo++
  const head = `${stepNo}. ${title}`
  say()
  say(`  ${c.step(head)}`)
  say(`  ${c.rule('-'.repeat(head.length))}`)
}
/** Tests run several installs in one process. */
export const resetSteps = (): void => { stepNo = 0 }

// ── waiting on the browser ──────────────────────────────────────────────────

export type Wait = { intervalMs?: number; timeoutMs?: number; skipOnEnter?: boolean }

/** How often a wait asks, and for how long. Tests make both short. */
export const WAIT = { intervalMs: 2500, timeoutMs: 300_000 }

const FRAMES = '⠋⠙⠹⠸⠼⠴⠦⠧⠇⠏'

export function spinner(message: string): () => void {
  if (!process.stderr.isTTY) { say(`  ${message}`); return () => {} }
  let f = 0
  const draw = () => { process.stderr.write(`\r${fitLine(`  ${FRAMES[f++ % FRAMES.length]} ${message}`)}`) }
  draw()
  spinning = true
  const timer = setInterval(draw, 120)
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
    spinning = false
    clearInterval(timer)
    process.stderr.write('\r\x1b[2K')
  }
}

/**
 * Asks `check` until it says yes, the person presses Enter, or the time is
 * up, with a one-line spinner on a terminal. Replaces "press Enter when you
 * are done": the person is in the browser, and the terminal should notice
 * by itself when they have finished.
 */
export async function waitFor(message: string | (() => string), check: () => Promise<boolean>, opts: Wait = {}): Promise<'done' | 'skipped' | 'timeout'> {
  // A message that is a function is read at every frame, so what it says
  // (a scan's state) changes in place on the one line (Varsha's test, F10:
  // each new state printed a new line under the spinner's).
  const text = typeof message === 'function' ? message : () => message
  const interval = opts.intervalMs ?? WAIT.intervalMs
  const deadline = Date.now() + (opts.timeoutMs ?? WAIT.timeoutMs)
  const tty = !!process.stderr.isTTY
  const enter = opts.skipOnEnter ?? !!process.stdin.isTTY
  let skipped = false
  let wake = () => {}
  const onData = (b: Buffer) => { if (/[\r\n]/.test(String(b))) { skipped = true; wake() } }
  if (enter) { process.stdin.on('data', onData); process.stdin.resume() }
  let f = 0
  const draw = () => { process.stderr.write(`\r\x1b[2K${fitLine(`  ${FRAMES[f++ % FRAMES.length]} ${text()}`)}`) }
  const spin = tty ? setInterval(draw, 120) : null
  if (tty) { draw(); spinning = true } else say(`  ${text()}`)
  const pause = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r() } })
  try {
    for (;;) {
      // A blip is asked again; a key Sekura no longer accepts is not a blip.
      // Swallowed, it read as "No payment yet" minutes later, while the
      // account it was waiting on had been removed (Varsha's test v5, F6).
      try { if (await check()) return 'done' } catch (e) { if ((e as Error)?.name === 'SignedOut') throw e }
      if (skipped) return 'skipped'
      const left = deadline - Date.now()
      if (left <= 0) return 'timeout'
      await pause(Math.min(interval, left))
      if (skipped) return 'skipped'
    }
  } finally {
    if (spin) clearInterval(spin)
    spinning = false
    if (tty) process.stderr.write('\r\x1b[2K')
    if (enter) { process.stdin.off('data', onData); process.stdin.pause() }
  }
}

/**
 * A yes/no question that never wraps. The prompt library word-wraps a long
 * question but places the cursor as if the line were cut at the terminal's
 * edge, so any question wider than the window leaves the cursor in the middle
 * of a word ("rule", 29 November 2026; "here?", the same evening, in 0.5.0).
 * A question that fits is asked as it is; a longer one is printed above,
 * wrapped by us, and the prompt itself is the short form.
 */
// ── questions ───────────────────────────────────────────────────────────────
// Every question sits at the same two-space indent as the lines around it
// (29 November 2026: "clean and well polished"); the library put its "?" and
// "✔" at column 0. select and checkbox are re-exported with that theme, so a
// file asks through ui.js and never imports the library's own.
import { checkbox as inqCheckbox, select as inqSelect } from '@inquirer/prompts'

const PROMPT_THEME = { prefix: { idle: `  ${c.accent('?')}`, done: `  ${c.ok('✓')}` } }

export const select = <T,>(config: Parameters<typeof inqSelect<T>>[0]): Promise<T> =>
  inqSelect<T>({ ...config, theme: { ...PROMPT_THEME, ...(config.theme ?? {}) } })

export const checkbox = <T,>(config: Parameters<typeof inqCheckbox<T>>[0]): Promise<T[]> =>
  inqCheckbox<T>({ ...config, theme: { ...PROMPT_THEME, ...(config.theme ?? {}) } })

/** "(y/n)" in lower case, both letters (Sudhir, 29 November 2026: "keep both
 *  small case"). The library writes the default in capitals, "(Y/n)"; Enter
 *  still takes the default. Dim, as the library draws it. */
const YES_NO = { ...PROMPT_THEME, style: { defaultAnswer: (text: string) => `\x1b[2m(${text.toLowerCase()})\x1b[22m` } }

export async function ask(message: string, opts: { default: boolean; short: string }): Promise<boolean> {
  const { confirm } = await import('@inquirer/prompts')
  const cols = Math.max(40, process.stderr.columns || process.stdout.columns || 80)
  // "? " before it and " (Y/n) " after it.
  if (message.length + 10 <= cols) return confirm({ message, default: opts.default, theme: YES_NO })
  for (const line of wrapWords(message, cols - 4)) say(`  ${line}`)
  return confirm({ message: opts.short, default: opts.default, theme: YES_NO })
}

/** Plain word wrap at `width` characters; a single longer word keeps its own line. */
export function wrapWords(text: string, width: number): string[] {
  const out: string[] = []
  let line = ''
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) { out.push(line); line = word }
    else line = line ? `${line} ${word}` : word
  }
  if (line) out.push(line)
  return out
}
