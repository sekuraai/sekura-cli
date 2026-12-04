# Installer text, 0.5.24 (for editing)

Everything a first-time person reads when they run
`npx sekura@latest`, in the order they see it. Edit the wording in place; leave
the `{placeholders}` as they are (they are filled in when it runs). Lines
marked *(only when …)* appear only in that case. Text marked **(server)** comes
from dev.sekura.ai, not from the installer.

Colours: step headings magenta with a magenta underline, ✓ green, ⚠ yellow,
✗ red, your answers cyan, `(dim)` lines grey.

---

## Opening

```
Sekura  AI red team for your code            ("AI red team for your code" dim)

Sets up Sekura in your coding tools and gets your first scan ready.
You sign in once here; your tools use the same sign-in.
Nothing is scanned or charged until you agree.  (dim)

Server: {dev.sekura.ai}   (dim; only when not production)
```

## 1. Detect tools

```
✓ {Claude Code}  connected                   (when Sekura is already set up there)
⚠ {Cursor}  needs setup
○ {11} more supported tools, not installed here   (dim; "1 more supported tool" for one)
```

*(only when no tool is found)*
```
· No supported coding tool found on this machine.
Using one? Name it: npx sekura@latest init --tools claude. Every tool: {link}   (dim)
You can still set up your Sekura account here.
```

## 2. Choose tools

```
Every project · with skill · sign in with GitHub   (dim)
? Connect {Claude Code, Cursor and Antigravity}?
❯ Yes
  Choose: tools, where, skill, sign-in
  No, change nothing
```

*(after "Choose")*
```
? Which tools?                               (tick list of the detected tools)
? Where?
  Every project (your user settings)
  This project only ({~/projects/app})       (outside a project folder: shown, not pickable, "(run it inside a project folder)")
? Install the skill? It teaches your agent to quote every scan first. (y/n)
? Sign in to Sekura after the review? Your tools use the same sign-in. (y/n)
```

*(after "No")* `Nothing was changed.`

## 3. Review

```
· Sign in with GitHub (key kept in ~/.config/sekura/credentials.json)
· Claude Code: add Sekura with the claude command
· Cursor: add Sekura to ~/.cursor/mcp.json
· Antigravity: add Sekura to ~/.gemini/config/mcp_config.json
· Skill: ~/.claude/skills/sekura/SKILL.md
· Skill: ~/.agents/skills/sekura/SKILL.md
· Then: Terms, GitHub App, a repository, your first scan (quoted before it starts)
                                             (only what is still to do: a returning person sees "Then: a repository")
Nothing else is changed.  (dim)

? Apply? (y/n)
```

## 4. Sign in

```
Sign in with GitHub. Your code:

    {58E7-19FC}    (copied to your clipboard)

Opening https://github.com/login/device. Enter the code there and approve.
⠋ Waiting for approval on github.com (code expires in {15} min)

✓ Signed in as {sudhir@sekura.ai}  (new account)
```

*(when it fails)*
```
✗ {reason}
The sign-in did not finish, so nothing was changed. Run npx sekura@latest again to retry, or npx sekura@latest init --no-login to connect your tools without a key.
```

## 5. Connect tools

```
✓ Key for your coding tools  {name}   (name dim)
✓ Claude Code
✓ Cursor  ~/.cursor/mcp.json   (path dim)
✓ Antigravity  ~/.gemini/config/mcp_config.json
✓ Skill  ~/.claude/skills/sekura/SKILL.md
✓ Connected to {dev.sekura.ai}
   ("already set up", dim, after a tool that was already connected)
```

## 6. Terms

**(server)** the sentence agreed to, then the documents and the version:
```
I agree to the Sekura Terms of Service and have read the Privacy Policy. Accepted in the terminal, through the Sekura CLI.

Terms of Service   {https://dev.sekura.ai/terms/}     (link dim)
Privacy Policy     {https://dev.sekura.ai/privacy/}
Version {tos-2026-11-g+pp-2026-10-a}                  (dim)
```

```
? Do you accept?
❯ I accept
  Not now
? Send me product updates and security research? (y/n)
✓ Terms accepted (version {tos-2026-11-g+pp-2026-10-a})
```

*(Terms already accepted)* `✓ Terms already accepted (version {tos-2026-11-g+pp-2026-10-a})`

*(after "Not now")* `· Terms not accepted yet. A scan cannot start before that: run npx sekura@latest terms when you are ready.`

## 7. GitHub App and repository

*(app not installed anywhere)*
```
· Sekura GitHub App not installed yet, so there is nothing to scan.
? Install the Sekura GitHub App?
❯ Yes, open github.com (GitHub asks which repositories)
  Not now
Opened github.com in your browser.
   (when the browser did not open: "Open this link to install it:" and the link on its own line)
⠋ Finish the install on github.com; this continues by itself (Enter skips)
✓ The Sekura GitHub App is installed
```

*(app only on an account you collaborate on)*
```
· Sekura GitHub App not installed on {findsekura} yet. It reaches {one repository} through {sekura-ai}, where you collaborate.
? Install the Sekura GitHub App on {findsekura}?
❯ Yes, open github.com (GitHub asks which repositories)
  No, pick from the repositories Sekura can already scan
✓ The Sekura GitHub App is installed on {findsekura}
```

*(the list)*
```
· Sekura GitHub App installed on {findsekura}. Repositories it can reach:
? Which repository should Sekura scan?
❯ {findsekura/DVWA} (private)
  {findsekura/empty}  (empty, nothing to scan)
  Another repository: give Sekura access on GitHub
  Skip for now
```

*(when the install is not finished)* `· Not there yet; you can finish the install later with npx sekura@latest repos --add`

## 8. First scan

```
  Free with the code NPMSCAN: this is your first scan. Enter the code on the Stripe page that opens and the $10 becomes $0; without it the scan costs $10.

? Wanna go to Stripe to complete the checkout process to start the first scan of {findsekura/DVWA}? (Y/n)
```

*(the code sentence comes from the quote, fetched before the question; when the quote has none, the question stays "See the quote for your first scan of {repo}?")*

**(server)** the quote, as the installer lays it out (labels and "Nothing has been started or charged." and the version dim; headings bold):
```
Before Sekura scans {findsekura/DVWA}: read the authorization below, and agree only if it is right.
Nothing has been started or charged.

Repository   {findsekura/DVWA}
Price        $10 (one-time scan)
Payment      {Visa •••• •••• •••• 4242 (default) or a Stripe Checkout page}   (paid scans only)

Authorization to test

You confirm
  a) I own this repository, or its owner has given me written permission to test it.
  b) Testing it is lawful and breaks no hosting provider's or other third party's terms.
  c) If I name a live app, I control its host, and the login I give is a test account I created for this.
  d) I accept Section 4 of the Terms of Service, including that testing can disrupt what it tests and that I indemnify Sekura, without a cap, for any breach.

Sekura commits
  1. We prove each finding without destroying data or leaving changes.
  2. No denial-of-service, social engineering or phishing.
  3. We test only what you name: the repository, and the live host if you name one.
  4. Signed in, we act only as your test account. Nothing is deleted, paid for or sent.
  5. At most 20 requests a second to your host.
  6. You can cancel a scan for five minutes after it is queued. After that it runs to the end.
  7. Secrets we find are reported, then discarded. Your login is used only while a scan runs.

I confirm (a) to (d) for the repository on this page, and any live app and test account shown with it, and I am authorized to do so for its owner.

Version single-scan-2026-11-a
```

```
? Do you agree, and start the scan of {findsekura/DVWA}? (y/n)
**(server)** what started, in plain words: `Your first scan is free: nothing is charged. The free first scan of {findsekura/DVWA} has started and is queued (scan id {…}). The report is emailed to {you@example.com} when it finishes. Your authorization is recorded on your account.`
✓ The scan of {findsekura/DVWA} started. Scan id {…}.
⠋ Scan {id} is {queued} (Enter stops watching; the scan carries on)   (one line; the state changes in place)
✓ {3} findings: {1 high, 2 medium}
    1. [high] {title} — {file:line}
✓ Report saved to {./sekura-report-….pdf}
```

*(when the account's first scan is free but this key cannot start it)*
```
Your first scan is free. Start it on the website: {https://dev.sekura.ai/app/start}
? Open it in your browser? (y/n)
```

*(after "No")* `No scan started. When you are ready: npx sekura@latest scan {findsekura/DVWA}`

## 9. Next steps

```
✓ Ready: {Claude Code, Cursor, Antigravity}

In each tool:
· Claude Code: start a new Claude Code session, then type /sekura.
· Cursor: restart Cursor (or reload MCP servers in Settings → MCP).
· Antigravity: restart Antigravity (or refresh in Manage MCP servers).

Scan from your coding tool (quoted first, starts only when you agree):
· Claude Code: /sekura scan {findsekura/DVWA}    (/sekura help lists every command)
· Cursor: ask "scan {findsekura/DVWA} with Sekura"
Or from this terminal: npx sekura@latest scan {findsekura/DVWA}
   (against any server but sekura.ai, every printed command reads "npx sekura@latest --endpoint {https://dev.sekura.ai} …")

Docs and every other tool: {https://sekura.ai/connect/}   (dim)
```

---

## Monthly plans (`plan start`, `plan change`, `plan schedule`)

```
? When should it scan?
❯ On a day and time each week
  On demand: you start each scan yourself with sekura plan run (at most once in seven days)
? Time zone? ({America/New_York})            (this machine's zone; any IANA zone)
? Which day? Monday
? At what time (24-hour, {America/New_York})? 09:00
```

*(when Sekura cannot use the schedule)* `✗ That schedule cannot be used: {reason}. Nothing was changed or charged. Choose another:` and the questions again.

The plan-change quote opens `Sekura would move {o/r} to {More frequently}. Here is the change.`, then `Nothing has been changed or charged.` (dim) and the aligned `Repository`, `Plan now`, `New plan`, `Schedule`, `Charged today` lines.

## Paying on Stripe Checkout

```
✓ Opened Stripe Checkout in your browser.
· Enter the code {NPMSCAN} on the Stripe page: the {$10} becomes {$0}.   (first scan only; the code and the amounts are the server's)
⠋ Complete the payment in your browser; this continues by itself (Enter stops waiting)
✓ Payment received. The scan of {o/r} started: scan id {…} (queued).
```

*(Enter, then "Cancel this payment?" yes)* `✓ The payment was cancelled. Nothing was charged, and you can ask again whenever you like.` and nothing after it.
