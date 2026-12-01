# sekura

Set up [Sekura](https://sekura.ai) and scan your GitHub repositories from the terminal, and connect your coding tools in the same run.

```bash
npx sekura@latest
```

Sekura is an AI red team as a service: it scans a GitHub repository you have granted it, exploits what it finds to prove each finding, and delivers a report. One run of `npx sekura@latest` takes a new person from nothing to a finished first scan: it signs you in with a GitHub code, shows you the Terms to accept, opens the Sekura GitHub App install on github.com, lets you pick a repository, quotes the first scan, and, once you agree, starts it, follows it and saves the report. The only browser pages are github.com (approve the code, install the App) and Stripe (enter a card, when a scan is paid).

It also writes Sekura's remote MCP server (`https://sekura.ai/mcp`) into the coding tools on your machine and installs a skill that teaches the agent the quote-then-confirm rule, so the same account works from Claude Code, Cursor, Codex and the rest. This package runs no server.

Every step is read from your account, so a second run carries on where the first one stopped.

## Which Sekura servers do this today

The GitHub-code sign-in, the Terms in the terminal, the report download and a free first scan started from the terminal need a Sekura server with CLI onboarding switched on. Both `sekura.ai` and `dev.sekura.ai` have it. Against a server that does not offer the new sign-in, the CLI notices and uses the Sekura-page sign-in instead: you approve on a Sekura page, the Terms and the GitHub App are finished on Sekura pages the CLI opens and waits on, `report` and `billing --open` give you a link, and a first scan is quoted at its price. `--legacy-login` asks for that sign-in on any server. Every other command works the same either way.

## What a first run does

1. **Detects** the tools on this machine: Claude Code, Cursor, GitHub Copilot in VS Code, OpenAI Codex, Kiro, Cline, Zed, Antigravity, OpenCode, JetBrains Junie, Factory Droid, Tabnine, Devin and Goose. With none found it says how to name one (`--tools`) and carries on with your account.
2. **Asks one question**, with every detected tool, your user configuration, the skill and the sign-in as the defaults: `Connect Claude Code, Cursor and OpenAI Codex?`, under a line that reads `Every project · with skill · sign in with GitHub`. With more than three tools the question is `Connect these 5 tools?` and their names go on the line above. Answer **Yes**, **No**, or **Choose** to pick the tools, where (every project, or this project only when run inside one), the skill and the sign-in. A flag answers its own question and skips it.
3. **Shows the plan** before anything happens, one line for each step: the file Sekura is added to, or the tool's own command, then the skill. Then it asks **Apply?** `--dry-run` prints the detail instead and stops there: each file and the exact entry, with `Authorization: Bearer <your key, after sign-in>` where the key will go (a key you already have is shown as `sek_live_…abcd`).
4. **Signs you in.** It prints a code, copies it to your clipboard and opens `github.com/login/device`; you enter the code and approve. Over SSH, in a container, or with `--no-browser`, it prints the address instead of opening it. If the sign-in does not finish, nothing is written and the run stops with exit code 4.
5. **Writes the tool entries and the skill**, one step at a time, saying what each did. Your tools get a key of their own (see Your keys). Files that are not plain JSON (Zed's `settings.json` with comments, for one) are never rewritten; you are shown the lines to add. Codex and Devin cannot take a key in their configuration, so the CLI prints the one command that signs each in (`codex mcp login sekura`, `devin mcp login sekura`).
6. **Checks** that the Sekura server answers and takes your key.
7. **The Terms.** It prints the consent sentence and links to the documents, then asks **I accept** or **Not now**, and whether you want product emails. Nothing is accepted for you: `--yes` skips this step.
8. **The GitHub App.** If Sekura cannot scan anything yet, or not the repository in this folder, it opens the install page on github.com and carries on by itself once the repository shows up. Enter skips the wait.
9. **A repository.** This folder's GitHub remote first, otherwise your pick. It is saved as the default for `scan` and `plan`.
10. **A first scan**, when the account has none yet. The quote is printed as Sekura gives it, with the authorization wording and the price, and nothing starts until you agree. It is the $10 one-time scan: Stripe Checkout opens, the CLI prints the code to enter there (NPMSCAN, which makes it $0), and it waits for the payment. After the first scan, a repository is scanned on a monthly plan (`plan start`); Sekura sells no other one-time scan. Then it follows the scan (Enter stops watching; the scan carries on), prints the findings by severity and saves the report as `sekura-report-<scan-id>.html`.
11. **Says what is next in each tool**, such as "Claude Code: start a new Claude Code session, then type /sekura", and how to scan again from the terminal.

## Commands

| Command | What it does |
|---|---|
| `sekura`, `sekura init` | The first run above. |
| `login`, `logout` | Sign in with a GitHub code and give your connected tools their key, and nothing more; `logout` revokes the sign-in key on Sekura and forgets it here. |
| `status` (alias `account`) | Your account (sign-in, Terms, email, GitHub App, repositories, plans, cards) and which tools here are connected. |
| `doctor` | The same checklist, with the command to run for each thing that is not ready. Exits 4 when signed out, 5 when the account is not ready. |
| `terms` | Show the Terms and accept them. `--json` prints the version and text hash. |
| `repos [--add]` | The repositories Sekura can scan; `--add` opens the GitHub App install and waits for the new ones. |
| `scan [repo]` | Quote, agree, start, follow, findings, report. `--no-watch` returns once it has started. |
| `scan show <id> [--watch]`, `scan cancel <id>` | One scan's status and findings; cancel inside its cancel window, shown first. |
| `scans` | Your scans and their status. |
| `findings <id>`, `report <id>` | A scan's findings; the report saved to a file (`-o` names it, `--open` opens it). |
| `plans` | Repositories on a monthly plan. |
| `plan start [repo]` | Start a monthly plan: `--tier weekly` (Weekly) or `--tier frequent` (More frequently), with `--weekday`, `--every`, `--time`, `--tz` or `--on-demand`. In a terminal it asks for each one, the time zone with this machine's as the default, and asks again when Sekura cannot use a schedule. |
| `plan schedule [repo]`, `plan run [repo]`, `plan cancel [repo]` | Change when a plan runs, run its next scan now, end it. Each is shown first. |
| `billing [--open]` | Your saved cards, masked, and your monthly plans. `--open` opens Stripe to add or change a card and waits for the change. |
| `pay [link] --plan <id>` | Open a Checkout link from a quote and wait for the payment; `--abandon --plan <id>` cancels a pending one. |
| `uninstall` | Remove the entries, the skill and the guidance block, and revoke the saved keys. |

`[repo]` is `owner/repo`. Left out, it is your saved default, then this folder's GitHub remote.

## Rules every command follows

- **Quote, shown, agree, start.** Anything that starts, changes or cancels something first prints what Sekura will do, with the authorization wording and the price exactly as the server gives them, and asks. No is exit code 3 and changes nothing.
- **Without a terminal** (an agent, a script, CI) there are two ways, and no third:
  - `--quote` prints the quote, saves it for 15 minutes and starts nothing; `--confirm <quoteId>` then starts exactly that quote. This is how an agent starts something: quote, show the person, confirm after their yes.
  - `--yes --max-price <usd>` agrees to a quote at or under that price. `--yes` alone never starts anything paid or authorized: it exits 6.
- **`--card`** picks the saved card to charge: `default`, its last four digits, or its id. Without a saved card, the payment is a Stripe Checkout page.
- **`--json`** on read commands and on `--quote` puts the data on stdout and nothing else there; everything said to a person goes to stderr.
- **`--no-browser`** prints links instead of opening them.

| Exit code | Meaning |
|---|---|
| 0 | Done. |
| 1 | An error. |
| 2 | Stopped waiting (you pressed Enter, or the wait ran out); what was started carries on. |
| 3 | Declined: you said no, closed Checkout unpaid, or the price was above `--max-price`. |
| 4 | Not signed in. |
| 5 | The account is not ready: the Terms, the email address or the GitHub App. `sekura doctor` says which. |
| 6 | Agreement is needed and there is no terminal to give it in. |
| 7 | A payment needs a browser and none can be opened here. |

## Paying

The quote lists how you can pay:

- **A saved card**, shown only by brand and last four (`Visa •••• •••• •••• 4242`). Pick one and it is charged right there, with no browser.
- **Stripe Checkout.** The CLI opens the page and waits; when the payment lands it shows the scan id and follows the scan. Your first payment is always made this way, and the card you use is saved for next time.
- **Change a card** with `sekura billing --open`.

From a coding tool the agent does the same through the MCP tools, running `npx sekura@latest pay "<link>" --plan <id>` for a Checkout link. Nothing is charged without a quote and your yes, and only the card you pick is charged.

## Flags of `init`

| Flag | What it does |
|---|---|
| `-y, --yes` | No questions: every detected tool, user scope, the skill, and the key in `SEKURA_API_KEY` or the one `sekura login` saved. Signs in nowhere, accepts no Terms and starts no scan. |
| `--tools <ids>` | Only these, comma-separated: `claude`, `cursor`, `copilot`, `codex`, `kiro`, `cline`, `zed`, `antigravity`, `opencode`, `jetbrains`, `factory`, `tabnine`, `devin`, `goose`. |
| `--scope <user\|project>` | `user` (every project, the default) or `project` (this directory). |
| `--no-skill` | The MCP server only: no skill, no guidance block. |
| `--no-login` | No sign-in and no account step here; each tool opens a Sekura sign-in the first time it uses Sekura. |
| `--no-scan` | Stop after the repository; no first scan is offered. |
| `--no-browser` | Print links instead of opening them. |
| `--legacy-login` | Sign in on a Sekura page instead of with a GitHub code. `--device` then uses a code on another device, the default over SSH (`SSH_CONNECTION`, `SSH_TTY`), in Codespaces, devcontainers (`REMOTE_CONTAINERS`) and Gitpod. |
| `--dry-run` | Show the plan and change nothing. Never signs in and needs no key. |
| `--no-verify` | Do not check that the Sekura server answers. |
| `--endpoint <url>` | Use another Sekura server instead of `https://sekura.ai`, such as `https://dev.sekura.ai` or a local one at `http://127.0.0.1:8787`. The same as setting `SEKURA_ENDPOINT`. Works with every command. |

Without a terminal and without `--yes`, `init` shows the plan and writes nothing. Project scope never writes a key, because project files get committed.

```bash
npx sekura@latest                       # set up and scan; the same as init
npx sekura@latest init --yes            # every detected tool, user scope, with the skill, no questions
npx sekura@latest init --dry-run        # show the plan and change nothing
npx sekura@latest init --scope project  # this project only: .mcp.json, .cursor/mcp.json, AGENTS.md …
npx sekura@latest init --tools claude,cursor --no-skill --no-scan
npx sekura@latest doctor                # what is still missing before a scan can start
npx sekura@latest scan owner/repo       # quote, agree, start, follow, report
npx sekura@latest scan owner/repo --quote --json        # for an agent: the quote and its id, nothing started
npx sekura@latest scan owner/repo --confirm q_abc123    # start exactly that quote
npx sekura@latest plan start owner/repo --tier weekly --weekday monday --time 09:00
npx sekura@latest report <scan-id> -o report.html
npx sekura@latest billing --open        # add or change a card on Stripe
npx sekura@latest logout                # revoke the sign-in key and forget it here
npx sekura@latest uninstall             # remove the entries, the skill and the guidance block; revoke the saved keys
SEKURA_API_KEY=sek_live_… npx sekura@latest init --yes   # unattended, with a key from Settings
npx sekura@latest --endpoint https://dev.sekura.ai       # against another Sekura server
```

## Another Sekura server

`SEKURA_ENDPOINT` (or `--endpoint`) points the sign-in, the server check, the links and the address written into each tool at another Sekura server:

```bash
SEKURA_ENDPOINT=https://dev.sekura.ai npx sekura@latest init
npx sekura@latest init --endpoint http://127.0.0.1:8787
```

Against any server other than `sekura.ai`, every command the CLI prints carries `--endpoint <server>`, so it reaches the same server when you copy it.

The address must be `https://`, or `http://` for `127.0.0.1` or `localhost` only (use `127.0.0.1` for a local server), with or without `/mcp` at the end. The default is `https://sekura.ai`. Each server's key is kept under that server's address in `credentials.json`, and a key saved for one server is never sent to another. After a sign-in on another server, a run without the override stays on that server (see Your keys); run `sekura init --endpoint https://sekura.ai` to point your tools back at `https://sekura.ai`.

## What it writes

| Tool | User scope | Project scope |
|---|---|---|
| Claude Code | `claude mcp add --transport http -s user sekura …`, or `~/.claude.json` → `mcpServers.sekura` (always the file when it carries your key) | `.mcp.json` |
| Cursor | `~/.cursor/mcp.json` → `mcpServers.sekura` | `.cursor/mcp.json` |
| GitHub Copilot in VS Code | the VS Code user `mcp.json` → `servers.sekura` | `.mcp.json` |
| OpenAI Codex | `codex mcp add sekura --url …`, or `~/.codex/config.toml` → `[mcp_servers.sekura]` | — |
| Kiro | `~/.kiro/settings/mcp.json` | `.kiro/settings/mcp.json` |
| Cline | `~/.cline/data/settings/cline_mcp_settings.json` (shared by the extension, v4 and later, and the Cline CLI) | — |
| Zed | `~/.config/zed/settings.json` → `context_servers.sekura` (shown by hand when the file has comments) | — |
| Antigravity | `~/.gemini/config/mcp_config.json` → `serverUrl` | `.agents/mcp_config.json` |
| OpenCode | `~/.config/opencode/opencode.json` → `mcp.sekura` | `opencode.json` |
| JetBrains Junie | — | `.junie/mcp/mcp.json` |
| Factory Droid, Tabnine | the tool's own `mcp add` command | — |
| Devin | `devin mcp add -s user …`; read back from `~/.config/devin/mcp_config.json` (or `config.json`), since `devin mcp list` also shows what Devin imports from Claude Code | — |
| Goose | `~/.config/goose/config.yaml` → `extensions.sekura` (`streamable_http`) | — |

The skill goes to `~/.agents/skills/sekura/SKILL.md` and, when Claude Code is present, `~/.claude/skills/sekura/SKILL.md`; in project scope to the same paths under the project, plus a section between `<!-- sekura:start -->` and `<!-- sekura:end -->` in `AGENTS.md` (and `CLAUDE.md` if one exists). Reruns replace only what sits between the markers.

## What stays untouched

- Every other server, setting and file. The installer sets one key, `sekura`, and reads nothing else.
- Your source code isn't read or uploaded by this installer.

## Your keys

Signing in with a GitHub code creates two Sekura keys:

- **The CLI's own key**, named "Sekura CLI (your computer's name)". It carries the `cli` scope, which only this sign-in grants and which is what lets the terminal accept the Terms, download a report and manage cards. It stays in `~/.config/sekura/credentials.json` (under `$XDG_CONFIG_HOME` when that is set) and is never written into a coding tool.
- **Your tools' key**, named "Sekura CLI (your computer's name) tools", with read and write only. It is the one written as an `Authorization: Bearer` header into each tool's user configuration, and it is recorded beside the CLI's key so it can be revoked later.

With the Sekura-page sign-in (`--legacy-login`, or a server without CLI onboarding) there is one key, used for both.

The keys are stored in plain text. Every file the CLI writes one into, its own and each tool's, is set to mode 0600 (readable by you only), and `~/.config/sekura` to 0700; a tool that later rewrites its own file may set its own mode. On Windows the files keep the permissions of your user folder. A key never appears on a command line: for Claude Code it is written into `~/.claude.json` rather than passed to `claude mcp add`. `SEKURA_API_KEY` in the environment is used instead of the saved key when it is set. Nothing printed ever shows a whole key. Any program running as you can read these files, a coding agent with a shell included; the `cli` scope keeps the account steps away from tools that only speak MCP, not from your own machine.

- **One sign-in per Sekura server.** A rerun of `init` or `login` uses the saved keys while Sekura still takes them, so it makes no new ones. Keys for `dev.sekura.ai` are kept beside the ones for `sekura.ai` in the same file, and neither replaces the other.
- **The server follows the key.** Without `SEKURA_ENDPOINT` or `--endpoint`, the CLI talks to the server your saved key is from, and every link it prints is on that server. It says so when that is not `sekura.ai`.
- **Codex and Devin** sign in with keys of their own; the CLI prints the command and runs nothing.
- **See or revoke a key** at [sekura.ai/app/settings](https://sekura.ai/app/settings) → Agents and API keys. Revoking one there ends it everywhere at once; run `sekura login` for a new one.
- **`sekura logout`** revokes the CLI's own key on Sekura and removes it here. The key your tools use was made from that sign-in, so Sekura ends it too; run `npx sekura@latest` again to sign in and give them a new one. With a single Sekura-page key, `logout` only removes the saved copy, because your tools are using it.
- **`sekura uninstall`** removes the entries (with their key), the skill and the guidance block. Then it revokes your tools' key and the CLI's key on the server that made them, and deletes the saved copies. If that server cannot revoke a key from the CLI, it tells you which key to revoke in Settings. `SEKURA_API_KEY` is never revoked: it is a key you made. `--keep-login` keeps the saved keys, and revokes nothing.
- **`--no-login`** writes no key anywhere.

Review before running: the source is this repository, the package is [`sekura` on npm](https://www.npmjs.com/package/sekura), and `--dry-run` prints every write the wizard would make.

## Every tool, by hand

The page at [sekura.ai/connect](https://sekura.ai/connect/) has the file or screen for every tool, including the ones this installer cannot reach (claude.ai, Replit, Lovable, Bolt, v0, and the rest).

## Help

Write to [support@sekura.ai](mailto:support@sekura.ai).

## Licence

MIT.
