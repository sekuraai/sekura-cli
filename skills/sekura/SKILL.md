---
name: sekura
description: Use when the user wants a GitHub repository scanned for vulnerabilities, wants to read scan findings or a report, or wants to put a repository on a monthly plan. Covers the sekura MCP tools and the rule that every scan and plan is quoted first and started only after the user agrees.
argument-hint: "[help | repos | scan <owner/repo> | scans | scan-status <scan> | findings <scan> | report <scan> | cancel <scan|owner/repo> | monthly <owner/repo> | change <owner/repo> | schedule <owner/repo> | plans | billing]"
---

# Sekura

Sekura is an AI red team as a service. It scans a GitHub repository the user has
granted it, exploits what it finds to prove each finding, and delivers a report.
The `sekura` MCP server (https://sekura.ai/mcp) exposes it to this tool. Signing in is the
user's GitHub login: if a tool answers that the user is signed out,
tell them to run `npx sekura@latest login` in a terminal (it signs in once and
gives every tool a key), or to run `/mcp`, choose `sekura`, and approve in the
browser.

## Commands

When the user types `/sekura` followed by arguments (here: `$ARGUMENTS`), read
the first word:

- `help`, `-h`, `--help` or `?`: reply with the help text below exactly as written,
  and call no tool.
- nothing: call `getAccount` and `listRepositories`, summarise who is signed in,
  anything the account still needs (see Setup, below), and the repositories
  Sekura can scan, then end with "Type `/sekura help` for commands."
- `repos`: `listRepositories`.
- `scan <owner/repo>`: `quoteScan` for that repository, then the two-step rule below. Only the account's first scan (free with the code NPMSCAN) or a scan Sekura owes is quoted; any other answers `once_not_sold`: offer Weekly or More frequently and quote with `quoteAlways`.
- `scans`: `listScans`.
- `scan-status <scan>`: `getScan`. `findings <scan>`: `getScanFindings`.
- `report <scan>`: `getReportLink`.
- `cancel <scan>`: `previewCancelScan` with that scan id. `cancel <owner/repo>`:
  `previewCancelPlan` with that repository. An argument with a `/` in it is a
  repository; anything else is a scan id. Then the two-step rule below.
- `monthly <owner/repo>` (or `always <owner/repo>`, its older name):
  `quoteAlways` for that repository, then the two-step rule. There are two
  monthly plans: Weekly (`tier` `always`, the default) and More frequently
  (`tier` `pro`). Use `pro` only when the user asks for More frequently, and
  call it More frequently, never by its schedule kind (`daily`). It needs a
  schedule; if the user gave none, ask before quoting. Always ask the time zone, and offer the computer's own first (run `date +%Z` or read the system's zone); never assume one, such as America/Los_Angeles.
  - Weekly: a weekday and a time (`schedule.kind` `weekly`), or on demand. At most
    one scan in seven days.
  - More frequently: every day, every second day or every third day at a time
    (`schedule.kind` `daily`, `everyDays` 1, 2 or 3), or on demand. At most one scan
    a day.
  - On demand: `onDemand` true, keeping the plan's own `kind`, with `minute` and
    `tz`. Nothing runs until the user asks; `quoteRunNow` then `runNow` starts each scan.
- `change <owner/repo>`: move the repository to the other monthly plan, up to More
  frequently (`tier` `pro`) or down to Weekly (`tier` `always`), or change its
  schedule. Never assume the direction from the plan it is on: unless the user
  named the plan, first ask which plan they want, Weekly or More frequently, then ask
  the schedule on that plan and its time zone. If they pick the plan the repository
  is already on, it is a schedule change only: `quoteSchedule`, then the two-step
  rule (`updateSchedule`), never `quotePlanChange`. Otherwise `quotePlanChange` and
  the two-step rule (`changePlan`). Say the money as the quote does: an upgrade
  charges the whole difference between the two monthly prices now; a downgrade
  charges nothing. The renewal date does not change.
- `schedule <owner/repo>`: `quoteSchedule` for that repository with the schedule
  the user gives (ask for one if they gave none), then the two-step rule.
- `plans`: `getPlans`. `billing`: `getBilling`.
- anything else: treat the whole text as an ordinary request about Sekura.

The help text:

```
Sekura: AI red team scans for your GitHub repositories

  /sekura                         account and repositories at a glance
  /sekura repos                   repositories Sekura can scan
  /sekura scan <owner/repo>       quote your first scan; it starts only after you agree
  /sekura scans                   your scans and their status
  /sekura scan-status <scan>      one scan's progress
  /sekura findings <scan>         a scan's findings, with proof
  /sekura report <scan>           link to the report
  /sekura cancel <scan>           what cancelling a scan means; cancels only after you agree
  /sekura cancel <owner/repo>     the same for a repository's monthly plan
  /sekura monthly <owner/repo>    quote a monthly plan: Weekly or More frequently
  /sekura change <owner/repo>     move a monthly plan up or down (Weekly, More frequently)
  /sekura schedule <owner/repo>   change when a monthly plan runs
  /sekura plans                   repositories on a monthly plan
  /sekura billing                 what is being billed
  /sekura help                    this list

Every scan and plan is quoted first (price and authorization) and started
only after you say yes. Cancelling is shown first too.

Setup, in a terminal:
  npx sekura@latest               sign in, the Terms, the GitHub App, a repository
  npx sekura@latest doctor        what is still missing before a scan can start
  npx sekura@latest terms         read and accept the Terms
  npx sekura@latest repos --add   give the Sekura GitHub App more repositories
  npx sekura@latest billing       your saved cards (--open to add or change one)
  npx sekura@latest status        your account, and what is connected on this machine

Documentation:    https://sekura.ai/connect/
Support:          support@sekura.ai
```

## Tools

The server has twenty tools. Read, change nothing, no confirmation:

- `getAccount`: who is signed in, whether the Terms are accepted and the email verified, where the Sekura GitHub App is installed, and what is billed. Call it first.
- `listRepositories`: the repositories the Sekura GitHub App is installed on. `refresh` true asks GitHub again, for an installation made a moment ago.
- `listScans`, `getScan`, `getScanFindings`, `getReportLink`: scans, their status, their findings and the report.
- `getPlans`, `getBilling`: the repositories on a monthly plan, and a billing summary without card numbers.

Quote, then confirm. The quote changes nothing and charges nothing:

- `quoteScan` → `startScan`: the account's first scan, or a scan Sekura owes. After the first scan there is no one-time scan.
- `quoteAlways` → `startAlways`: a monthly plan (Weekly or More frequently) for one repository.
- `quoteSchedule` → `updateSchedule`: change when a repository on a monthly plan is scanned. It charges nothing.
- `quotePlanChange` → `changePlan`: move a repository between Weekly and More frequently. Moving up charges the whole difference between the two monthly prices now and keeps the renewal date; moving down charges nothing and refunds nothing, and the lower price applies from the renewal.
- `quoteRunNow` → `runNow`: run a monthly plan's next scan now: brought forward on a schedule, started on demand. It is one of the plan's own runs, so there is no charge. Over the plan's limit it is refused with the first day a scan may start; tell the user that day.

Preview, then act. The preview cancels nothing:

- `previewCancelScan` → `cancelScan`: stop a scan inside its five-minute window.
- `previewCancelPlan` → `cancelPlan`: end a repository's monthly plan.

## The two-step rule

A scan or a plan is never started in one call.

1. Call the quote: `quoteScan` with `repository`, or `quoteAlways` with
   `repository`, `schedule` and, if the user chose one, `tier`. It answers with
   prose (what will run, against which repository, the authorization wording,
   the price, and how it can be paid) and a JSON block whose `confirmArguments`
   are the exact arguments of the confirm: for `startScan` the `repository`,
   `disclosureVersion` and `amountCents`; for `startAlways` the same plus
   `schedule` and `tier`.
2. Show the prose to the user as it stands, including the price and the
   authorization wording, and ask whether they agree. Start nothing until they
   have said yes in the conversation.
3. Then call `startScan` or `startAlways` with `confirmArguments` exactly as the
   quote returned them, plus the `payment` for the way the user chose to pay (see
   Paying, below). Never invent a `disclosureVersion` or an `amountCents`, never
   reuse one from an older quote, and never call a confirm before the user has
   said yes. A confirm without the `disclosureVersion` is refused.

If the confirm is refused because the wording or the price changed, the answer
carries a fresh quote: show that one to the user and ask again.

Cancelling is the same: call `previewCancelScan` (with `scanId`) or
`previewCancelPlan` (with `planId` or `repository`), show its answer to the
user, and call `cancelScan` or `cancelPlan` with the same arguments only after
they agree.

Changing a schedule and running a plan's scan now are the same two steps:
`quoteSchedule` or `quoteRunNow`, shown to the user, then `updateSchedule` or
`runNow` with `confirmArguments` exactly as returned, which carry the `quoteId`.
A `quoteId` holds for 15 minutes and for that account, plan and schedule only.

## Paying

The quote's `paymentOptions` are the only ways to pay. Show them to the user as a
numbered list, each by its `label`, in the quote's order, and ask which one they
want together with whether they agree:

- With saved cards: one line per card, masked as the quote gives it (for example
  `Visa •••• •••• •••• 4242`), then `Pay with a Checkout link`, then
  `Change payment method`. Never show more of a card than the quote does.
- With no saved card: only `Pay with a Checkout link`. The first payment is
  always made in the browser, and the card used there is saved for next time.

Then:

- **A saved card**: call the confirm with that option's `payment`, which is
  `{ "savedCard": { "card": "pm_…" } }` with the card the user picked. Only that
  card is charged, in place, with no browser. Relay the answer: what was charged
  to which card ("Charged $10 to Visa ending 4242"), the scan id and the link.
- **Pay with a Checkout link**: call the confirm with no `payment`. It answers 402
  with `checkoutUrl` and `planId`. Run, in the terminal, with a timeout of ten
  minutes:

  ```
  npx sekura@latest pay "<checkoutUrl>" --plan <planId>
  ```

  It opens the link in the user's browser (where they are signed in to Sekura)
  and waits until the payment lands, then prints the scan id and link, or that
  Checkout was closed unpaid. Tell the user the page is open and you are
  waiting, then relay what it printed. If the command cannot run here, give the
  user the link to open, and once they say they have paid, call `getPlans` and
  report the plan and its scan.
- **Change payment method**: starts and charges nothing. Run
  `npx sekura@latest billing --open`, which opens the page where the user adds
  or changes a card and waits for the change. Then call the quote again and show
  its updated list of cards, and ask again.

Nothing is charged without a quote and the user's yes, and only the card the user
picked is charged.

## The Sekura CLI

The same operations are commands of `npx sekura@latest` in a terminal: `scan`,
`scans`, `scan show`, `scan cancel`, `findings`, `report`, `plans`,
`plan start`, `plan schedule`, `plan run`, `plan cancel`, `billing`, `terms`,
`repos`, `doctor` and `status`. Prefer the MCP tools above. If you run the CLI
for the user instead, the two-step rule is the same and has one form:

1. Run the command with `--quote` (add `--json` to read it as data). It prints
   the quote and a quote id, and starts nothing.
2. Show the quote to the user as it stands and ask whether they agree.
3. Only after their yes, run the same command with `--confirm <quoteId>`.

Never pass `--yes` to a command that starts, changes or cancels anything, and
never accept the Terms for the user: `npx sekura@latest terms` is theirs to run.
Exit code 4 means signed out, 5 that the account is not ready (Terms, email or
the GitHub App), 6 that agreement is needed, 7 that a payment needs a browser.

## What to tell the user

- A refusal (`ok: false` with a `code`) is an expected answer, not a failure: relay its words as they are, and never show the person its code (such as `once_not_sold`) or an internal id (such as a `plan_…` id).
- After the first scan, a repository is scanned on a monthly plan; Sekura sells no one-time scan. A new account's first scan is quoted with `quoteScan` like any scan: $10 on a Stripe Checkout page, free with the code NPMSCAN, which the user types there themselves. Say so in the quote, and after their yes give them the Checkout link; never offer a saved card for it.
- The plans a user can buy here: a monthly plan for
  one repository, Weekly ($10 a month per repository) or More frequently ($25 a
  month per repository). The quote's price is the one that counts. There is no
  trial. Enterprise is quoted by Sekura: give no price or plan name for it.
- When `getAccount` says the Terms are not accepted or the GitHub App is not installed, tell the user to run `npx sekura@latest` in a terminal (or `npx sekura@latest terms`, or `npx sekura@latest repos --add`), or give them the link it names; for an unverified email, give the link. A scan cannot start before that.
- One Sekura account at a time. If the `sekura` server you were set up with fails (signed out, a 401, "connection is no longer valid"), stop and tell the user: their Sekura sign-in here no longer works, and give the full command for the server this tool points at, as this skill writes it: `npx sekura@latest login`. A copy installed for a server other than sekura.ai already carries its `--endpoint` in every command; if the `sekura` server's address in this tool's settings is on a server other than sekura.ai and the command here has no `--endpoint`, add `--endpoint` with that server's origin (for example `--endpoint https://dev.sekura.ai`). Never answer from another Sekura connection instead, such as the claude.ai connector: it can be a different account on a different server, with other scans and prices. If you use one at the user's request, first say which account and server it is (`getAccount`).
- A scan can take a while. Offer `getScan` to check on it rather than polling in a loop.
- Findings carry proof. When summarising, keep the evidence the finding gives; do not soften a severity.
- Sekura scans only repositories the user has granted through the Sekura GitHub App. To add one: `npx sekura@latest repos --add` in a terminal.

Documentation for every tool and client: https://sekura.ai/connect/
Support: support@sekura.ai
