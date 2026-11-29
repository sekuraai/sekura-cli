// The steps after the install that used to happen inside the coding tool:
// signing in, the Terms, the GitHub App and a repository. Shared by `init`
// and `login`. Nothing here starts a scan or charges anything: every scan is
// quoted and agreed in the coding tool. Where the person has to finish
// something in the browser, the terminal asks Sekura until it is done
// rather than waiting for Enter.

import { redact, saveKey, signIn } from './auth.js'
import { getAccount, type Account } from './api.js'
import { carriesKey, HOST, nextStep, onPath, SERVER_NAME, type Tool } from './catalogue.js'
import type { Step } from './plan.js'
import { cross, dot, say, spinner, tick } from './ui.js'

export type Session = { key: string; account: Account | null }

/** A fresh sign-in, in this machine's browser or with a code on another
 *  device. Null when it did not finish; the tools then sign in on their own. */
export async function signInHere(opts: { device?: boolean } = {}): Promise<Session | null> {
  say()
  let stop = () => {}
  try {
    const key = await signIn({
      device: opts.device,
      onUrl: (url) => {
        say('  Opening your browser to sign in to Sekura with GitHub. If it does not open, go to:')
        say(`  ${url}`)
        say()
        stop = spinner(`Waiting for the sign-in in your browser… up to 5 minutes; Ctrl-C to stop`)
      },
      onDevice: (why) => { stop(); say(`  Signing in with a code, because ${why}.`) },
      onCode: (c) => {
        stop()
        say()
        say(`  On any device, open ${c.uri} and enter ${c.userCode}`)
        if (c.complete) say(`  Or open ${c.complete}`)
        say()
        const minutes = c.expiresIn ? Math.max(1, Math.round(c.expiresIn / 60)) : null
        stop = spinner(`Waiting for you to approve on ${HOST}…${minutes ? ` the code expires in ${minutes} min;` : ''} Ctrl-C to stop`)
      },
    })
    stop()
    let account: Account | null = null
    try { account = await getAccount(key) } catch { /* shown below as unknown */ }
    const where = saveKey(key, account?.email)
    say(`${tick} Signed in to Sekura as ${account?.email ?? account?.name ?? 'you'}; the key (${redact(key)}) is kept in ${where}`)
    return { key, account }
  } catch (e) {
    stop()
    say(`${cross} ${(e as Error).message}`)
    return null
  }
}

/** The tool's own sign-in command for a step whose entry cannot carry the
 *  key (Codex, Devin), when its binary is here. */
export function toolLogin(s: Step): string | null {
  if (s.kind !== 'tool' || !s.tool.login || carriesKey(s.target)) return null
  const bin = s.target.kind === 'command' ? s.target.bin : null
  return bin && onPath(bin) ? `${bin} ${s.tool.login.join(' ')}` : null
}

/** What to do in each tool now, so it loads the server. */
export function nextSteps(tools: Tool[]): void {
  say('  Next, in each tool:')
  for (const t of tools) say(`${dot} ${t.name}: ${nextStep(t)}`)
}

/** How to ask for a scan from each connected tool. */
export function howToScan(tools: string[], repo: string | null, _account?: Account | null): void {
  const target = repo ?? 'owner/repo'
  if (tools.length) {
    say('  To scan from your coding tool (every scan is quoted first and starts only after you agree):')
    for (const name of tools) {
      if (name === 'Claude Code') say(`${dot} ${name}: /${SERVER_NAME} scan ${target}    (/${SERVER_NAME} help lists every command)`)
      else say(`${dot} ${name}: ask "scan ${target} with Sekura"`)
    }
  }
  say(`  To scan from this terminal: npx sekura@latest scan${repo ? ` ${repo}` : ' owner/repo'}`)
  if (!repo) say('  No repository picked yet: run npx sekura@latest repos --add to give Sekura access to one.')
}
