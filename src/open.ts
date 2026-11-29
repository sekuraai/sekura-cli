import { spawn, spawnSync } from 'node:child_process'
import { platform } from 'node:os'
import { onPath } from './catalogue.js'
import { remoteSession } from './device.js'

/** Whether this machine has a browser to open. On Linux that takes a
 *  display and xdg-open; a bare server or container has neither, and the
 *  spawn's failure would only arrive after the URL was promised. */
export function hasBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform() === 'darwin' || platform() === 'win32') return true
  return !!(env.DISPLAY || env.WAYLAND_DISPLAY) && onPath('xdg-open')
}

/** Opens a URL in the default browser; false when there is none to ask. */
export function openBrowser(url: string): boolean {
  if (!hasBrowser()) return false
  const [cmd, args] = platform() === 'darwin' ? ['open', [url]]
    : platform() === 'win32' ? ['cmd', ['/c', 'start', '""', url.replace(/&/g, '^&')]]
    : ['xdg-open', [url]]
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true })
    child.on('error', () => {})
    child.unref()
    return true
  } catch { return false }
}

export type OpenOptions = { browser?: boolean; env?: NodeJS.ProcessEnv }

export type Opened =
  | { opened: true; url: string }
  | { opened: false; url: string; why: 'disabled' | 'remote' | 'no-browser' | 'failed'; remote?: string }

export function canOpen(opts: OpenOptions = {}): Opened['opened'] | Exclude<Opened, { opened: true }>['why'] {
  const env = opts.env ?? process.env
  if (opts.browser === false) return 'disabled'
  if (remoteSession(env)) return 'remote'
  return hasBrowser(env) ? true : 'no-browser'
}

export function openLink(url: string, opts: OpenOptions = {}): Opened {
  const env = opts.env ?? process.env
  if (opts.browser === false) return { opened: false, url, why: 'disabled' }
  const remote = remoteSession(env)
  if (remote) return { opened: false, url, why: 'remote', remote }
  if (!hasBrowser(env)) return { opened: false, url, why: 'no-browser' }
  return openBrowser(url) ? { opened: true, url } : { opened: false, url, why: 'failed' }
}

export function copyToClipboard(text: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (remoteSession(env)) return false
  const candidates: [string, string[]][] = platform() === 'darwin' ? [['pbcopy', []]]
    : platform() === 'win32' ? [['clip', []]]
    : [['wl-copy', []], ['xclip', ['-selection', 'clipboard']], ['xsel', ['--clipboard', '--input']]]
  for (const [bin, args] of candidates) {
    if (platform() !== 'win32' && !onPath(bin)) continue
    try {
      const r = spawnSync(bin, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000 })
      if (!r.error && r.status === 0) return true
    } catch { continue }
  }
  return false
}
