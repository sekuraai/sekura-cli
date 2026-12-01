// The tools `sekura init` can reach, and how each one takes a remote MCP
// server. One entry per tool, in the order of https://sekura.ai/connect/
// (docs/connector-master.md's order of reach). The config shapes are the
// ones the website's catalogue documents and tests against each vendor's
// docs (sekura-www, src/marketing/content/connect-tools.ts); a shape typed
// here that differs from the website's would be a connector that installs
// but never connects, so change both or neither.
//
// A tool is "present" when its config directory exists or its binary is on
// PATH. Presence decides what the wizard offers, never what it writes: the
// person chooses, and a tool they did not choose is not touched.

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir, platform } from 'node:os'
import { join, delimiter, isAbsolute } from 'node:path'
import { setCommandOrigin } from './ui.js'

/** The home directory, overridable for tests. */
export const home = (): string => process.env.SEKURA_HOME || homedir()

/** Where the saved keys live (auth.ts reads and writes the file). Here,
 *  because the address below is read from it before anything else loads. */
export const credentialsPath = (): string => join(process.env.XDG_CONFIG_HOME || join(home(), '.config'), 'sekura', 'credentials.json')

export const PRODUCTION = 'https://sekura.ai/mcp'

/** An address the CLI will send a key to: https, or http on this machine. */
export function usableEndpoint(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const u = new URL(raw.trim())
    const local = u.hostname === '127.0.0.1' || u.hostname === 'localhost'
    return u.protocol === 'https:' || (local && u.protocol === 'http:') ? raw.trim() : null
  } catch { return null }
}

/** The server the last saved key was made for. Without it, a run with no
 *  SEKURA_ENDPOINT after a sign-in on dev.sekura.ai checked sekura.ai, found
 *  none of the entries it had just written, and linked to production's
 *  Settings for a key production had never seen (27 November 2026). */
function savedEndpoint(): string | null {
  try { return usableEndpoint((JSON.parse(readFileSync(credentialsPath(), 'utf8')) as { current?: unknown })?.current) } catch { return null }
}

const fromEnv = process.env.SEKURA_ENDPOINT?.trim()
const fromSaved = fromEnv ? null : savedEndpoint()
/** SEKURA_ENDPOINT, else the server the saved key belongs to, else production. */
export const ENDPOINT = fromEnv || fromSaved || PRODUCTION
/** Where ENDPOINT came from, so a run against another server says so. */
export const ENDPOINT_SOURCE: 'env' | 'saved' | 'default' = fromEnv ? 'env' : fromSaved ? 'saved' : 'default'
/** Every link the CLI prints is on the server it talks to: dev.sekura.ai's
 *  pages for a dev key, never production's. */
export const ORIGIN = new URL(ENDPOINT).origin
// Every command printed from here on names this server unless it is
// production (ui.ts, withEndpoint).
setCommandOrigin(ORIGIN === new URL(PRODUCTION).origin ? null : ORIGIN)
/** The server's host, where prose names it: sekura.ai, or dev.sekura.ai. */
export const HOST = new URL(ENDPOINT).host
export const link = (path: string): string => `${ORIGIN}${path.startsWith('/') ? path : `/${path}`}`
export const SERVER_NAME = 'sekura'
export const DOCS = `${ORIGIN}/connect/`
export const SETTINGS = `${ORIGIN}/app/settings`
export const KEYS_PAGE = `${SETTINGS} → Agents and API keys`
export const SUPPORT = 'support@sekura.ai'

/** One line naming the server, for a run that is not against production. */
export const serverNote = (): string | null =>
  ENDPOINT === PRODUCTION ? null
    : `Server: ${new URL(ENDPOINT).host}${ENDPOINT_SOURCE === 'env' ? '' : ' (your saved sign-in; SEKURA_ENDPOINT picks another)'}`

/** VS Code's user directory, where Copilot's `mcp.json` lives. */
export function codeUserDir(h = home()): string {
  switch (platform()) {
    case 'darwin': return join(h, 'Library', 'Application Support', 'Code', 'User')
    case 'win32': return join(process.env.APPDATA || join(h, 'AppData', 'Roaming'), 'Code', 'User')
    default: return join(process.env.XDG_CONFIG_HOME || join(h, '.config'), 'Code', 'User')
  }
}

const xdg = (h: string) => process.env.XDG_CONFIG_HOME || join(h, '.config')

/** Cline's MCP settings. Since v4 the extension and the Cline CLI share one
 *  file under ~/.cline/data (cline/cline, sdk/packages/shared/src/storage/
 *  paths.ts, resolveMcpSettingsPath), with the same three overrides. The
 *  file in VS Code's global storage is only migrated from, once per source,
 *  so an entry written there after that is never read. */
export function clineSettingsPath(h = home()): string {
  const explicit = process.env.CLINE_MCP_SETTINGS_PATH?.trim()
  if (explicit) return explicit
  const data = process.env.CLINE_DATA_DIR?.trim() || join(process.env.CLINE_DIR?.trim() || join(h, '.cline'), 'data')
  return join(data, 'settings', 'cline_mcp_settings.json')
}

/** True when a VS Code extension is installed: its folder is `<publisher.name>-<version>`. */
function hasExtension(h: string, id: string): boolean {
  try { return readdirSync(join(h, '.vscode', 'extensions')).some((d) => d.toLowerCase().startsWith(`${id}-`)) } catch { return false }
}

/** Goose's config directory: ~/.config/goose on macOS and Linux (Goose uses
 *  the XDG layout on both), %APPDATA%\Block\goose\config on Windows. */
export function gooseDir(h = home()): string {
  if (platform() === 'win32') return join(process.env.APPDATA || join(h, 'AppData', 'Roaming'), 'Block', 'goose', 'config')
  return join(xdg(h), 'goose')
}

/** Devin's own user configuration: ~/.config/devin on macOS and Linux,
 *  %APPDATA%\\devin on Windows. */
export function devinFile(h: string, name: string): string {
  if (platform() === 'win32') return join(process.env.APPDATA || join(h, 'AppData', 'Roaming'), 'devin', name)
  return join(xdg(h), 'devin', name)
}

/** True when `bin` is an executable on PATH. */
export function onPath(bin: string): boolean {
  return pathOf(bin) !== null
}

export function pathOf(bin: string): string | null {
  const exts = platform() === 'win32' ? ['.exe', '.cmd', '.bat', ''] : ['']
  const dirs = isAbsolute(bin) || /[\\/]/.test(bin) ? [''] : (process.env.PATH || '').split(delimiter).filter(Boolean)
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = dir ? join(dir, bin + ext) : bin + ext
      if (existsSync(candidate)) return candidate
    }
  }
  return null
}

/** How Sekura is written for one tool and one scope. Listed in order of
 *  preference: a command is used when its binary is on PATH, else the next
 *  target; a `link` is never applied, only shown. A command with `get` can
 *  be asked whether the entry is already there, so a rerun reads "already
 *  there" instead of the tool's own "already exists" refusal. A command with
 *  `list` prints every server the tool has, one per line, which answers the
 *  same question for a tool with no `get`, and lets `status` say "not
 *  connected" instead of "ask the tool". A `yaml` target is one entry under
 *  a top-level mapping (Goose's `extensions`). */
export type Target =
  | { kind: 'json'; path: string; key: string; entry: Record<string, unknown> }
  | { kind: 'toml'; path: string; table: string; lines: string[] }
  | { kind: 'yaml'; path: string; key: string; lines: string[] }
  | { kind: 'command'; bin: string; add: string[]; remove: string[]; get?: string[]; list?: string[]; own?: string[] }
  | { kind: 'link'; href: string; note: string }

export type Tool = {
  id: string
  name: string
  /** Present on this machine. */
  detect: (h: string, cwd: string) => boolean
  /** The user-scope targets. With a key, the entry carries it as an
   *  Authorization header where the tool takes one, so the tool never asks
   *  the person to sign in. Project files never get the key: they are
   *  committed and shared. */
  user: (h: string, key?: string) => Target[]
  project?: (cwd: string) => Target[]
  /** How the person signs in when the entry carries no key. */
  signIn: string
  /** What to do in the tool once the entry is written, so it loads the
   *  server; NEXT when the tool has nothing more specific. */
  next?: string
  /** The tool's own sign-in command, for a tool whose entry cannot carry a
   *  key: run by the CLI once the browser is already signed in to sekura.ai. */
  login?: string[]
}

/** Stands in for the key in the plan shown before the sign-in. Not a key
 *  shape (no sek_ prefix), so it is never redacted into one, and writers.ts
 *  refuses to write a target that carries it. */
export const PENDING_KEY = '<your key, after sign-in>'

const SIGN_IN = `the first time the tool uses Sekura, a ${HOST} page opens in your browser: sign in with GitHub and approve.`
const url = { url: ENDPOINT }
const http = { type: 'http', url: ENDPOINT }
/** The header a key is sent in, as JSON configurations spell it. */
const auth = (key?: string) => (key ? { headers: { Authorization: `Bearer ${key}` } } : {})
/** The generic next step, for a tool with nothing more specific. */
export const NEXT = (name: string) => `restart ${name} so it loads the sekura server.`
export const nextStep = (t: Tool): string => t.next ?? NEXT(t.name)
/** True when a target sends a key, so its tool needs no sign-in. */
export const carriesKey = (t: Target): boolean => JSON.stringify(t).includes('Bearer sek_')

export const TOOLS: Tool[] = [
  {
    id: 'tools-claude', name: 'Claude Code',
    detect: (h) => existsSync(join(h, '.claude')) || existsSync(join(h, '.claude.json')) || onPath('claude'),
    user: (h, key) => [
      ...(key ? [] : [{ kind: 'command' as const, bin: 'claude', add: ['mcp', 'add', '--transport', 'http', '-s', 'user', SERVER_NAME, ENDPOINT], remove: ['mcp', 'remove', '-s', 'user', SERVER_NAME], get: ['mcp', 'get', SERVER_NAME] }]),
      { kind: 'json', path: join(h, '.claude.json'), key: 'mcpServers', entry: { ...http, ...auth(key) } },
    ],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.mcp.json'), key: 'mcpServers', entry: http }],
    signIn: `type /mcp in Claude Code, choose ${SERVER_NAME}, and sign in with GitHub.`,
    next: `start a new Claude Code session, then type /${SERVER_NAME}.`,
  },
  {
    id: 'tools-cursor', name: 'Cursor',
    detect: (h) => existsSync(join(h, '.cursor')) || onPath('cursor'),
    user: (h, key) => [{ kind: 'json', path: join(h, '.cursor', 'mcp.json'), key: 'mcpServers', entry: { ...url, ...auth(key) } }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.cursor', 'mcp.json'), key: 'mcpServers', entry: url }],
    signIn: SIGN_IN,
    next: `restart Cursor (or reload MCP servers in Settings → MCP).`,
  },
  {
    id: 'tools-copilot', name: 'GitHub Copilot in VS Code',
    detect: (h) => existsSync(codeUserDir(h)),
    user: (h, key) => [{ kind: 'json', path: join(codeUserDir(h), 'mcp.json'), key: 'servers', entry: { ...http, ...auth(key) } }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.mcp.json'), key: 'mcpServers', entry: http }],
    signIn: SIGN_IN,
    next: `reload the VS Code window (Command Palette → Developer: Reload Window), then use Copilot Chat in Agent mode.`,
  },
  {
    id: 'tools-codex', name: 'OpenAI Codex',
    detect: (h) => existsSync(join(h, '.codex')) || onPath('codex'),
    user: (h) => [
      { kind: 'command', bin: 'codex', add: ['mcp', 'add', SERVER_NAME, '--url', ENDPOINT], remove: ['mcp', 'remove', SERVER_NAME], list: ['mcp', 'list'] },
      { kind: 'toml', path: join(h, '.codex', 'config.toml'), table: `mcp_servers.${SERVER_NAME}`, lines: [`url = "${ENDPOINT}"`] },
    ],
    signIn: `run codex mcp login ${SERVER_NAME}, or sign in when Codex first uses Sekura.`,
    next: `start a new codex session.`,
    login: ['mcp', 'login', SERVER_NAME],
  },
  {
    id: 'tools-kiro', name: 'Kiro',
    detect: (h) => existsSync(join(h, '.kiro')) || onPath('kiro'),
    user: (h, key) => [{ kind: 'json', path: join(h, '.kiro', 'settings', 'mcp.json'), key: 'mcpServers', entry: { ...url, ...auth(key) } }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.kiro', 'settings', 'mcp.json'), key: 'mcpServers', entry: url }],
    signIn: SIGN_IN,
    next: `restart Kiro (or reconnect ${SERVER_NAME} in the MCP servers view of the Kiro panel).`,
  },
  {
    id: 'tools-cline', name: 'Cline',
    // A fresh v4 install has no global-storage folder until the extension
    // writes one, so the installed extension and ~/.cline count too.
    detect: (h) => existsSync(join(h, '.cline')) || hasExtension(h, 'saoudrizwan.claude-dev') || existsSync(join(codeUserDir(h), 'globalStorage', 'saoudrizwan.claude-dev')),
    user: (h, key) => [{ kind: 'json', path: clineSettingsPath(h), key: 'mcpServers', entry: { type: 'streamableHttp', url: ENDPOINT, ...auth(key) } }],
    signIn: SIGN_IN,
    next: `reload the VS Code window, or start a new session in the Cline CLI; Cline's MCP Servers view should show ${SERVER_NAME}.`,
  },
  {
    id: 'tools-zed', name: 'Zed',
    detect: (h) => existsSync(join(xdg(h), 'zed')) || onPath('zed'),
    user: (h, key) => [{ kind: 'json', path: join(xdg(h), 'zed', 'settings.json'), key: 'context_servers', entry: { ...url, ...auth(key) } }],
    signIn: `${SIGN_IN} Zed keeps the sign-in in your system keychain.`,
    next: `Zed reads settings.json again by itself; start a new thread in the Agent Panel.`,
  },
  {
    id: 'tools-antigravity', name: 'Antigravity',
    detect: (h) => existsSync(join(h, '.gemini', 'config')),
    user: (h, key) => [{ kind: 'json', path: join(h, '.gemini', 'config', 'mcp_config.json'), key: 'mcpServers', entry: { serverUrl: ENDPOINT, ...auth(key) } }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.agents', 'mcp_config.json'), key: 'mcpServers', entry: { serverUrl: ENDPOINT } }],
    signIn: SIGN_IN,
    next: `restart Antigravity (or refresh in Manage MCP servers).`,
  },
  {
    id: 'tools-opencode', name: 'OpenCode',
    detect: (h) => existsSync(join(xdg(h), 'opencode')) || onPath('opencode'),
    user: (h, key) => [{ kind: 'json', path: join(xdg(h), 'opencode', 'opencode.json'), key: 'mcp', entry: { type: 'remote', url: ENDPOINT, ...auth(key) } }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, 'opencode.json'), key: 'mcp', entry: { type: 'remote', url: ENDPOINT } }],
    signIn: `OpenCode registers itself with Sekura and opens the sign-in on first use; ${SIGN_IN}`,
    next: `start a new opencode session.`,
  },
  {
    id: 'tools-jetbrains', name: 'JetBrains Junie',
    detect: (h, cwd) => existsSync(join(cwd, '.junie')) || existsSync(join(h, '.junie')),
    user: () => [{ kind: 'link', href: `${DOCS}#tools-jetbrains`, note: 'Junie reads a project file; run sekura init --scope project in the project, or follow the page.' }],
    project: (cwd) => [{ kind: 'json', path: join(cwd, '.junie', 'mcp', 'mcp.json'), key: 'mcpServers', entry: url }],
    signIn: `type /mcp in Junie and sign in with GitHub.`,
  },
  {
    id: 'tools-factory', name: 'Factory Droid',
    detect: (h) => existsSync(join(h, '.factory')) || onPath('droid'),
    user: () => [
      { kind: 'command', bin: 'droid', add: ['mcp', 'add', SERVER_NAME, ENDPOINT, '--type', 'http'], remove: ['mcp', 'remove', SERVER_NAME], list: ['mcp', 'list'] },
      { kind: 'link', href: `${DOCS}#tools-factory`, note: 'droid is not on PATH; run the command from the page in a terminal where it is.' },
    ],
    signIn: `type /mcp in Droid and sign in to ${SERVER_NAME}.`,
    next: `start a new droid session.`,
  },
  {
    id: 'tools-tabnine', name: 'Tabnine CLI',
    detect: () => onPath('tabnine'),
    user: () => [{ kind: 'command', bin: 'tabnine', add: ['mcp', 'add', SERVER_NAME, ENDPOINT, '--type', 'http'], remove: ['mcp', 'remove', SERVER_NAME], list: ['mcp', 'list'] }],
    signIn: 'run /mcp auth in the Tabnine CLI.',
    next: `start a new tabnine session.`,
  },
  {
    id: 'tools-devin', name: 'Devin Desktop and the Devin CLI',
    detect: () => onPath('devin'),
    // `devin mcp list` also lists the servers Devin imports from Claude
    // Code's ~/.claude.json (and Cursor's, Zed's, OpenCode's), so after a
    // Claude Code-only setup Devin read as connected though the CLI never
    // wrote to it (Varsha's test, R1). Its own entry is read from its own
    // files (docs.devin.ai, MCP configuration: mcp_config.json since
    // v3000.3, mcpServers in config.json before). `-s user`: without it,
    // `devin mcp add` writes to the folder the CLI was run in.
    user: (h) => [{
      kind: 'command', bin: 'devin', add: ['mcp', 'add', '-s', 'user', SERVER_NAME, ENDPOINT], remove: ['mcp', 'remove', SERVER_NAME], list: ['mcp', 'list'],
      own: [devinFile(h, 'mcp_config.json'), devinFile(h, 'config.json')],
    }],
    signIn: `run devin mcp login ${SERVER_NAME}.`,
    next: `start a new devin session, or restart Devin Desktop.`,
    login: ['mcp', 'login', SERVER_NAME],
  },
  {
    id: 'tools-goose', name: 'Goose',
    detect: (h) => existsSync(gooseDir(h)) || onPath('goose'),
    // The streamable_http shape of Goose's ExtensionConfig (block/goose,
    // crates/goose/src/agents/extension.rs; documentation/docs/guides/config-files.md).
    user: (h, key) => [{ kind: 'yaml', path: join(gooseDir(h), 'config.yaml'), key: 'extensions', lines: [
      'type: streamable_http', `name: ${SERVER_NAME}`, 'enabled: true', `uri: ${ENDPOINT}`,
      'envs: {}', 'env_keys: []', key ? `headers: { Authorization: "Bearer ${key}" }` : 'headers: {}', 'timeout: 300', 'bundled: null', 'available_tools: []',
    ] }],
    signIn: SIGN_IN,
    next: `start a new goose session, or restart Goose Desktop.`,
  },
]

export const toolById = (id: string): Tool | undefined => TOOLS.find((t) => t.id === id)

/** The first target that can be applied: a command only when its binary is on PATH. */
export function pickTarget(targets: Target[]): Target | null {
  for (const t of targets) {
    if (t.kind === 'command' && !onPath(t.bin)) continue
    return t
  }
  return null
}
