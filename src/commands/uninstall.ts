// `sekura uninstall`: take the sekura entry out of every tool it was written
// to, and the skill and guidance with it unless asked to keep them. Nothing
// else in any file is touched. The key the CLI saved is revoked on the
// server that made it before the copy is forgotten: until 0.4.2 it was only
// deleted here, and stayed live on Sekura with nobody holding it. Sign-ins
// a tool keeps in its own store (Codex, Devin) are keys the CLI never sees;
// the person is pointed at Settings → Agents and API keys for those.

import { Command } from 'commander'
import { confirm } from '@inquirer/prompts'
import { buildPlan, detectTools, removalLabel, removeStep, type Scope } from '../plan.js'
import { credentialsPath, forgetAllKeys, hostOf, keyName, revokeKey, savedKeys } from '../auth.js'
import { revokeSessionKey, toolKeyName } from '../session.js'
import { KEYS_PAGE, serverNote } from '../catalogue.js'
import { cross, dot, say, tick } from '../ui.js'

/** The Settings page on the server a key belongs to. */
const keysPageOf = (endpoint: string): string => `${new URL(endpoint).origin}/app/settings → Agents and API keys`

export async function runUninstall(opts: { yes?: boolean; keepSkill?: boolean; keepLogin?: boolean; scope?: Scope; cwd?: string }): Promise<number> {
  const cwd = opts.cwd ?? process.cwd()
  const scope = opts.scope ?? 'user'
  const interactive = !opts.yes && process.stdin.isTTY && process.stderr.isTTY
  const plan = buildPlan({ tools: detectTools(cwd).map((t) => t.id), scope, skill: !opts.keepSkill, cwd })
  const saved = opts.keepLogin ? [] : savedKeys()
  say()
  const note = serverNote()
  if (note) say(`  ${note}`)
  say('  This will remove Sekura from:')
  for (const s of plan.steps) say(`${dot} ${removalLabel(s)}`)
  for (const k of saved) say(`${dot} the key saved for ${hostOf(k.endpoint)}: revoked on Sekura, then deleted from ${credentialsPath()}`)
  for (const k of saved) if (k.toolKey && k.toolKey !== k.key) say(`${dot} the key your coding tools were given for ${hostOf(k.endpoint)}: revoked on Sekura`)
  say('  and change nothing else.')
  say()
  if (!opts.yes && !interactive) { say('  There is no terminal to ask in, so nothing was changed. Run sekura uninstall --yes to remove.'); say(); return 0 }
  if (interactive && !(await confirm({ message: 'Remove?', default: false }))) { say('  Nothing was changed.'); return 0 }
  let failed = 0
  for (const s of plan.steps) {
    const r = removeStep(s)
    if (r.status === 'removed' || r.status === 'ran') say(`${tick} ${r.where}`)
    else if (r.status === 'absent') say(`${dot} ${r.where}: nothing to remove`)
    // A file this installer never rewrites (comments) is one it never wrote
    // to either; the person is told where to look, and nothing has failed.
    else if (r.status === 'by-hand') say(`${dot} ${r.where}: ${r.why}; ${r.snippet} by hand if it is there`)
    else { failed++; say(`${cross} ${r.where}: ${'why' in r ? r.why : r.status}`) }
  }
  // Revoked before the copy is deleted: once deleted, nothing here could
  // revoke it. A server that cannot revoke from here is not a failure of
  // the uninstall; the person is told which key to revoke, and where.
  for (const k of saved) {
    if (k.toolKey && k.toolKey !== k.key) {
      const t = await revokeKey(k.toolKey, k.endpoint)
      if (t === 'revoked') say(`${tick} Revoked your coding tools' key on ${hostOf(k.endpoint)}`)
      else say(`${dot} ${hostOf(k.endpoint)} did not revoke your coding tools' key from here. Revoke "${toolKeyName()}" at ${keysPageOf(k.endpoint)}.`)
    }
    const r = await revokeSessionKey(k.key, k.endpoint, k.kind)
    if (r === 'revoked') say(`${tick} Revoked the saved key on ${hostOf(k.endpoint)}`)
    else say(`${dot} ${hostOf(k.endpoint)} did not revoke the saved key from here. Revoke "${keyName()}" at ${keysPageOf(k.endpoint)}.`)
  }
  if (saved.length && forgetAllKeys()) say(`${tick} ${credentialsPath()}`)
  if (!opts.keepLogin && process.env.SEKURA_API_KEY?.trim()) say(`${dot} SEKURA_API_KEY is set. That key is yours, so it was not revoked.`)
  say()
  const ownLogins = plan.steps.flatMap((s) => (s.kind === 'tool' && s.tool.login ? [s.tool.name] : []))
  say(`  To end the connection on Sekura's side too: ${KEYS_PAGE}.`)
  if (ownLogins.length) {
    const many = ownLogins.length > 1
    say(`  ${ownLogins.join(' and ')} ${many ? 'sign' : 'signs'} in to Sekura with ${many ? 'keys of their own' : 'a key of its own'}. Revoke ${many ? 'those' : 'it'} there too.`)
  }
  say()
  return failed
}

export const uninstallCommand = new Command('uninstall')
  .description('Remove Sekura from every tool on this machine, and the skill; revoke the key it saved.')
  .option('-y, --yes', 'remove without asking')
  .option('--keep-skill', 'leave the skill and the guidance block in place')
  .option('--keep-login', 'leave the saved Sekura key in place, and do not revoke it')
  .option('--scope <scope>', 'user or project', 'user')
  .action(async (opts: { yes?: boolean; keepSkill?: boolean; keepLogin?: boolean; scope: Scope }) => {
    process.exitCode = (await runUninstall(opts)) ? 1 : 0
  })
