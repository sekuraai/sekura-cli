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

export const say = (s = ''): void => { process.stderr.write(s + '\n') }

export const print = (s = ''): void => { process.stdout.write(s + '\n') }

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
  const draw = () => { process.stderr.write(`\r  ${FRAMES[f++ % FRAMES.length]} ${message}`) }
  draw()
  const timer = setInterval(draw, 120)
  let stopped = false
  return () => {
    if (stopped) return
    stopped = true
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
export async function waitFor(message: string, check: () => Promise<boolean>, opts: Wait = {}): Promise<'done' | 'skipped' | 'timeout'> {
  const interval = opts.intervalMs ?? WAIT.intervalMs
  const deadline = Date.now() + (opts.timeoutMs ?? WAIT.timeoutMs)
  const tty = !!process.stderr.isTTY
  const enter = opts.skipOnEnter ?? !!process.stdin.isTTY
  let skipped = false
  let wake = () => {}
  const onData = (b: Buffer) => { if (/[\r\n]/.test(String(b))) { skipped = true; wake() } }
  if (enter) { process.stdin.on('data', onData); process.stdin.resume() }
  let f = 0
  const draw = () => { process.stderr.write(`\r  ${FRAMES[f++ % FRAMES.length]} ${message}`) }
  const spin = tty ? setInterval(draw, 120) : null
  if (tty) draw(); else say(`  ${message}`)
  const pause = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); wake = () => { clearTimeout(t); r() } })
  try {
    for (;;) {
      try { if (await check()) return 'done' } catch { /* a blip; ask again */ }
      if (skipped) return 'skipped'
      const left = deadline - Date.now()
      if (left <= 0) return 'timeout'
      await pause(Math.min(interval, left))
      if (skipped) return 'skipped'
    }
  } finally {
    if (spin) clearInterval(spin)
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
/** "(y/n)" in lower case, both letters (Sudhir, 29 November 2026: "keep both
 *  small case"). The library writes the default in capitals, "(Y/n)"; Enter
 *  still takes the default. Dim, as the library draws it. */
const YES_NO = { style: { defaultAnswer: (text: string) => `\x1b[2m(${text.toLowerCase()})\x1b[22m` } }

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
