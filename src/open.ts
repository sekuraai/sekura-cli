import { spawn, spawnSync } from 'node:child_process'
import { platform } from 'node:os'
import { join } from 'node:path'
import { HOST, onPath } from './catalogue.js'
import { remoteSession } from './device.js'

/** Whether this machine has a browser to open. On Linux that takes a
 *  display and xdg-open; a bare server or container has neither, and the
 *  spawn's failure would only arrive after the URL was promised. */
export function hasBrowser(env: NodeJS.ProcessEnv = process.env): boolean {
  if (platform() === 'darwin' || platform() === 'win32') return true
  return !!(env.DISPLAY || env.WAYLAND_DISPLAY) && onPath('xdg-open')
}

const BROWSER_PROTOCOLS = new Set(['https:', 'http:', 'file:'])

export function browserAddress(raw: string): string | null {
  let url: URL
  try { url = new URL(raw) } catch { return null }
  if (!BROWSER_PROTOCOLS.has(url.protocol)) return null
  return /[\s"]/.test(url.href) ? null : url.href
}

export function windowsUrlOpener(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot || env.windir
  return root ? join(root, 'System32', 'rundll32.exe') : 'rundll32.exe'
}

/** Opens a URL in the default browser; false when there is none to ask. */
export function openBrowser(url: string): boolean {
  if (!hasBrowser()) return false
  const href = browserAddress(url)
  if (!href) return false
  const windows = platform() === 'win32'
  const [cmd, args] = platform() === 'darwin' ? ['open', [href]]
    : windows ? [windowsUrlOpener(), ['url.dll,FileProtocolHandler', href]]
    : ['xdg-open', [href]]
  try {
    const child = spawn(cmd as string, args as string[], { stdio: 'ignore', detached: true, ...(windows ? { windowsVerbatimArguments: true, windowsHide: true } : {}) })
    child.on('error', () => {})
    child.unref()
    return true
  } catch { return false }
}

export type OpenOptions = { browser?: boolean; env?: NodeJS.ProcessEnv }

export type Opened =
  | { opened: true; url: string }
  | { opened: false; url: string; why: 'disabled' | 'remote' | 'no-browser' | 'failed' | 'untrusted'; remote?: string }

export function canOpen(opts: OpenOptions = {}): true | 'disabled' | 'remote' | 'no-browser' {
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

export function trustedLink(raw: string, hosts: ReadonlySet<string>): URL | null {
  let url: URL
  try { url = new URL(raw) } catch { return null }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost'
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null
  if (url.username || url.password) return null
  return hosts.has(url.host) ? url : null
}

export const SEKURA_HOSTS: ReadonlySet<string> = new Set([HOST])

export const GITHUB_APP_HOSTS: ReadonlySet<string> = new Set([HOST, 'github.com'])

export const NOT_OPENED = 'This link is not on a site this CLI opens, so it was not opened:'

export function openTrusted(raw: string, hosts: ReadonlySet<string>, opts: OpenOptions = {}): Opened {
  const url = trustedLink(raw, hosts)
  return url ? openLink(url.href, opts) : { opened: false, url: raw, why: 'untrusted' }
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
