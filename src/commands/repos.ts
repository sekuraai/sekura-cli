import { Command } from 'commander'
import { listRepositories, type Repository } from '../api.js'
import { EXIT } from '../exit.js'
import { requireKey } from '../flow.js'
import { currentGithubRepo } from '../repo.js'
import { defaultRepository } from '../state.js'
import { ensureApp, installLink, repositoriesOf, sayInstallWarnings } from '../steps.js'
import { dot, interactive, print, printJson, say, table } from '../ui.js'

export type ReposOptions = { add?: boolean; json?: boolean; browser?: boolean; cwd?: string }

export async function runRepos(opts: ReposOptions = {}): Promise<number> {
  const key = requireKey()
  const session = { key, account: null, kind: 'legacy' as const, fresh: false }
  let repos: Repository[]
  let installUrl: string
  if (opts.add) {
    const app = await ensureApp(session, { add: true, interactive: !opts.json && interactive(), browser: opts.browser, json: opts.json, soft: true })
    repos = app.repositories
    installUrl = app.link
  } else {
    const list = await listRepositories(key)
    if (!opts.json) sayInstallWarnings(list)
    repos = repositoriesOf(list)
    installUrl = installLink(session, list)
  }
  const here = currentGithubRepo(opts.cwd ?? process.cwd())
  const saved = defaultRepository()
  const is = (a: string | null, b: string) => !!a && a.toLowerCase() === b.toLowerCase()
  if (opts.json) {
    printJson({ repositories: repos.map((r) => ({ fullName: r.fullName, private: !!r.private, empty: !!r.empty, thisFolder: is(here, r.fullName), default: is(saved, r.fullName) })), installUrl })
    return EXIT.done
  }
  if (!repos.length) {
    say(`${dot} There is no repository Sekura can scan yet.${opts.add ? '' : ' Run npx sekura@latest repos --add to install the Sekura GitHub App.'}`)
    say()
    return EXIT.accountNotReady
  }
  for (const l of table(repos, [
    { header: 'Repository', value: (r) => r.fullName },
    { header: 'Visibility', value: (r) => (r.private ? 'private' : 'public') },
    { header: 'Note', value: (r) => [r.empty ? 'empty, nothing to scan' : '', is(here, r.fullName) ? 'this folder' : '', is(saved, r.fullName) ? 'default' : ''].filter(Boolean).join(', ') },
  ])) print(l)
  if (!opts.add) { say(); say('  To add repositories: npx sekura@latest repos --add') }
  return EXIT.done
}

export const reposCommand = new Command('repos')
  .description('List the repositories Sekura can scan; --add opens GitHub to give the Sekura GitHub App access to more.')
  .option('--add', 'open the GitHub App install page and wait until the new repositories show up')
  .option('--json', 'print the list as JSON on stdout')
  .option('--no-browser', 'print the link instead of opening it')
  .action(async (opts: ReposOptions) => { process.exitCode = await runRepos(opts) })
