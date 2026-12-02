import { Command } from 'commander'
import { input } from '@inquirer/prompts'
import { bareScanId, call, getPlans, isToolError, tools, type Cancelled, type Json, type Plan, type Schedule } from '../api.js'
import { EXIT, Exit, messageFor } from '../exit.js'
import { confirmQuote, requireKey, startWithPayment, type Outcome } from '../flow.js'
import { monthlyName } from '../payment.js'
import { select, cross, dot, interactive, printJson, printTable, say, type Column } from '../ui.js'
import { afterStart, alreadyHints, ready, resolveRepository, sayText, withQuoteOptions, withoutConfirm, type QuoteOptions } from './shared.js'

export type PlansOptions = { json?: boolean }

const when = (iso: string | null | undefined): string => (iso ? iso.replace('T', ' ').slice(0, 16) : '')

const stateOf = (p: Plan): string =>
  p.status === 'pending' ? 'waiting on a payment'
    : p.status === 'canceled' ? 'ended'
    : p.canceledAt ? `cancelled${p.currentPeriodEnd ? `, ends ${p.currentPeriodEnd.slice(0, 10)}` : ''}`
    : p.status

const COLUMNS: Column<Plan>[] = [
  { header: 'REPOSITORY', value: (p) => (p.owner && p.name ? `${p.owner}/${p.name}` : p.id) },
  // The first scan made free by NPMSCAN is named for what it was, as the
  // dashboard does (30 November 2026); never worded as an offer.
  { header: 'PLAN', value: (p) => monthlyName(p) ?? (p.billing === 'free' ? 'First scan (free)' : 'One-time scan') },
  { header: 'SCHEDULE', value: (p) => (monthlyName(p) ? p.schedule?.description ?? '' : '') },
  { header: 'STATE', value: stateOf },
  { header: 'NEXT RUN (UTC)', value: (p) => when(p.nextRunAt) },
  { header: 'LAST SCAN', value: (p) => (p.lastScan ? `${bareScanId(p.lastScan.id)} ${p.lastScan.status}` : '') },
]

export async function runPlans(opts: PlansOptions = {}): Promise<void> {
  const key = requireKey()
  const data = await ready(() => getPlans(key))
  const plans = data.plans ?? []
  if (!plans.length && !opts.json) { say(`${dot} No plans yet. Your first scan: npx sekura@latest scan owner/repo. A monthly plan: npx sekura@latest plan start owner/repo`); return }
  printTable(plans, COLUMNS, { json: opts.json, data })
  if (!opts.json && data.truncated) say(`${dot} There are more on your dashboard${data.dashboard ? `: ${data.dashboard}` : '.'}`)
}

export const plansCommand = new Command('plans')
  .description('List your plans by repository: the plan, its schedule, its state and its last scan.')
  .option('--json', 'print the plans as JSON on stdout')
  .action(async (opts: PlansOptions) => { await runPlans(opts) })

export type TierId = 'always' | 'pro'

const TIER_WORDS: Record<string, TierId> = { weekly: 'always', always: 'always', frequent: 'pro', frequently: 'pro', 'more-frequently': 'pro', pro: 'pro' }

export function tierOf(raw: string | undefined): TierId {
  const t = TIER_WORDS[(raw ?? 'weekly').trim().toLowerCase()]
  if (!t) throw new Exit(EXIT.error, `--tier takes weekly (Weekly) or frequent (More frequently); ${raw} is neither.`)
  return t
}

const cadenceOf = (tier: string | undefined): 'daily' | 'weekly' => (tier === 'pro' ? 'daily' : 'weekly')

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']

export function weekdayOf(raw: string): number {
  const v = raw.trim().toLowerCase()
  if (/^[0-6]$/.test(v)) return Number(v)
  const i = DAYS.findIndex((d) => d === v || d.slice(0, 3) === v)
  if (i < 0) throw new Exit(EXIT.error, `--weekday takes a day such as monday or mon, or 0 (Sunday) to 6 (Saturday); ${raw} is not one.`)
  return i
}

export function minuteOf(raw: string): number {
  const m = /^(\d{1,2}):(\d{2})$/.exec(raw.trim())
  const [h, min] = m ? [Number(m[1]), Number(m[2])] : [NaN, NaN]
  if (!m || h > 23 || min > 59) throw new Exit(EXIT.error, `--time takes a 24-hour time such as 09:00 or 23:30; ${raw} is not one.`)
  return h * 60 + min
}

const localZone = (): string => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' }
}

/** An IANA zone this machine's Intl knows, as the server checks it. */
export function validZone(raw: string): boolean {
  if (!raw.trim()) return false
  try { new Intl.DateTimeFormat('en-US', { timeZone: raw.trim() }); return true } catch { return false }
}

/** The day an on-demand Weekly plan carries. A server before 30 November
 *  2026 refuses an on-demand weekly schedule with no weekday ("a weekday is
 *  required … call quoteAlways again", Varsha's test, P4), though nothing
 *  runs on it; production is such a server, so the CLI always sends one. */
const ON_DEMAND_WEEKDAY = 1

export type ScheduleFlags = { onDemand?: boolean; weekday?: string; time?: string; tz?: string; every?: string | number }

const flagged = (f: ScheduleFlags): boolean => !!f.onDemand || f.weekday !== undefined || f.time !== undefined || f.every !== undefined

export function scheduleFromFlags(tier: string | undefined, f: ScheduleFlags): Schedule {
  const kind = cadenceOf(tier)
  const tz = f.tz?.trim() || localZone()
  if (!validZone(tz)) throw new Exit(EXIT.error, `--tz takes a time zone such as Europe/London or America/New_York; ${tz} is not one.`)
  const minute = f.time !== undefined ? minuteOf(f.time) : 540
  if (f.onDemand) {
    if (f.weekday !== undefined || f.every !== undefined) throw new Exit(EXIT.error, '--on-demand means no scheduled runs, so it does not go with --weekday or --every.')
    return kind === 'weekly' ? { kind, weekday: ON_DEMAND_WEEKDAY, minute, tz, onDemand: true } : { kind, minute, tz, onDemand: true }
  }
  if (kind === 'weekly') {
    if (f.every !== undefined) throw new Exit(EXIT.error, '--every is for More frequently (--tier frequent). Weekly takes --weekday and --time.')
    if (f.weekday === undefined) throw new Exit(EXIT.error, 'Weekly runs on one day of the week: add --weekday, such as --weekday monday, or --on-demand for no scheduled runs.')
    return { kind, weekday: weekdayOf(f.weekday), minute, tz }
  }
  if (f.weekday !== undefined) throw new Exit(EXIT.error, '--weekday is for Weekly. More frequently takes --every 1, 2 or 3 (days) and --time.')
  const every = f.every === undefined ? 1 : Number(f.every)
  if (![1, 2, 3].includes(every)) throw new Exit(EXIT.error, `--every takes 1, 2 or 3 (every day, every second day, every third day); ${f.every} is not one.`)
  return { kind, minute, tz, everyDays: every }
}

async function askSchedule(tier: string | undefined, givenTz?: string): Promise<Schedule> {
  const kind = cadenceOf(tier)
  const how = await select<'on-demand' | 'scheduled'>({
    message: 'When should it scan?',
    choices: [
      { name: kind === 'weekly' ? 'On a day and time each week' : 'On a schedule, every one to three days', value: 'scheduled' },
      { name: `On demand: you start each scan yourself with sekura plan run (${kind === 'weekly' ? 'at most once in seven days' : 'at most once a day'})`, value: 'on-demand' },
    ],
  })
  if (how === 'on-demand') return scheduleFromFlags(tier, { onDemand: true, tz: givenTz })
  // The time zone was shown in the time question but never asked (Varsha's
  // test, P1): this machine's zone is the default, and --tz answers it.
  const tz = givenTz?.trim() || (await input({
    message: 'Time zone?',
    default: localZone(),
    validate: (v) => validZone(v) || 'A time zone such as Europe/London or America/New_York',
  })).trim()
  const flags: ScheduleFlags = { tz }
  if (kind === 'weekly') {
    flags.weekday = String(await select<number>({ message: 'Which day?', choices: DAYS.map((d, i) => ({ name: d[0].toUpperCase() + d.slice(1), value: i })), default: 1 }))
  } else {
    flags.every = await select<number>({ message: 'How often?', choices: [{ name: 'Every day', value: 1 }, { name: 'Every second day', value: 2 }, { name: 'Every third day', value: 3 }] })
  }
  flags.time = await input({ message: `At what time (24-hour, ${tz})?`, default: '09:00', validate: (v) => /^([01]?\d|2[0-3]):[0-5]\d$/.test(v.trim()) || 'A time such as 09:00 or 23:30' })
  return scheduleFromFlags(tier, flags)
}

async function scheduleFor(tier: string | undefined, f: ScheduleFlags, command: string): Promise<Schedule> {
  if (flagged(f)) return scheduleFromFlags(tier, f)
  if (interactive()) return askSchedule(tier, f.tz)
  throw new Exit(EXIT.error, `${command} needs a schedule when there is no terminal to ask in: ${cadenceOf(tier) === 'weekly' ? '--weekday <day> --time <HH:MM>' : '--every <1|2|3> --time <HH:MM>'}, or --on-demand. --tz names the time zone; the default is this machine's.`)
}

/**
 * Quotes with a schedule, and asks for it again when the server refuses it.
 * An interactive run ended on the refusal, with words for an agent ("correct
 * the schedule and call quoteAlways again", Varsha's test, P4). A schedule
 * that came from flags is the caller's to correct, so that still ends the run.
 */
async function quoteSchedule(
  f: ScheduleFlags & { confirm?: string; yes?: boolean },
  ask: () => Promise<Json>,
  quote: (args: Json) => Promise<Outcome>,
): Promise<Outcome> {
  for (;;) {
    const args = await ask()
    try { return await quote(args) } catch (e) {
      const asked = !f.confirm && !f.yes && !flagged(f) && interactive()
      if (!asked || !isToolError(e, 'invalid_schedule')) throw e
      const why = /cannot be used: (.+?)\. Nothing/.exec(messageFor(e))?.[1]
      say(`${cross} That schedule cannot be used${why ? `: ${why}` : ''}. Nothing was changed or charged. Choose another:`)
    }
  }
}

const withScheduleOptions = (cmd: Command): Command => cmd
  .option('--on-demand', 'no scheduled runs: you start each scan with sekura plan run')
  .option('--weekday <day>', 'Weekly: the day it runs, such as monday')
  .option('--every <days>', 'More frequently: every 1, 2 or 3 days')
  .option('--time <HH:MM>', 'the time it runs, 24-hour; the default is 09:00')
  .option('--tz <zone>', 'the IANA time zone the time is in, such as Europe/London; the default is this machine\'s')

type FollowFlags = { watch?: boolean; report?: boolean; output?: string }

const withFollowOptions = (cmd: Command): Command => cmd
  .option('--watch', 'watch the scan it starts until it finishes (the default in a terminal)')
  .option('--no-watch', 'return as soon as it is started')
  .option('--no-report', 'do not save the report when the scan finishes')
  .option('-o, --output <file>', 'where to save the report')

export type PlanStartOptions = QuoteOptions & ScheduleFlags & FollowFlags & { tier?: string; cwd?: string }

export async function runPlanStart(repo: string | undefined, opts: PlanStartOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const tier = tierOf(opts.tier)
  const command = `npx sekura@latest plan start ${repository}`
  await ready(async () => {
    // Asked first, as plan change does: the four schedule questions came
    // before "already on a monthly plan" (Varsha's 0.5.20 test, 1 December
    // 2026, bug 14). The plans list not answering is no reason to stop; the
    // server refuses a second plan itself.
    if (!opts.confirm) {
      const plan = await planFor(key, repository).catch(() => undefined)
      if (plan && liveMonthly(plan)) {
        const sched = plan.schedule?.description ? `, scanned ${plan.schedule.description}` : ''
        throw new Exit(EXIT.error, `${repository} is already on ${monthlyName(plan) === 'Your monthly plan' ? 'a monthly plan' : monthlyName(plan)}${sched}. Nothing was started or charged.\n  ${alreadyHints(repository)}`, { code: 'already_always', planId: plan.id, repository })
      }
    }
    const agreed = await quoteSchedule(opts,
      async () => (opts.confirm ? { repository } : { repository, tier, schedule: await scheduleFor(tier, opts, command) }),
      (args) => confirmQuote({
        op: 'quoteAlways',
        args,
        fetch: () => tools.quoteAlways(key, args as { repository: string; schedule: Schedule; tier: string }),
        flags: opts,
        command,
        question: `Do you agree, and start ${tier === 'pro' ? 'More frequently' : 'Weekly'} for ${repository}?`,
        sayQuote: (text) => sayText(text, repository),
      }))
    if (agreed.kind !== 'agreed') return
    const outcome = await startWithPayment(key, agreed.confirmOperation, agreed.confirmArguments, { quoteId: agreed.quoteId, browser: opts.browser })
    await afterStart(key, outcome, { what: `The plan for ${repository}`, repository, watch: opts.watch, report: opts.report, output: opts.output, json: opts.json })
  }, { repository })
}

/** A monthly plan that is running and not cancelled: the server's test for
 *  already_always (sekura-www, src/connector/always.ts). A cancelled plan
 *  can be started again. */
export const liveMonthly = (p: Plan): boolean => p.status === 'active' && p.plan === 'always' && !p.canceledAt

async function planFor(key: string, repository: string): Promise<Plan | undefined> {
  const [owner, name] = repository.toLowerCase().split('/')
  const plans = (await getPlans(key)).plans ?? []
  const mine = plans.filter((p) => p.owner?.toLowerCase() === owner && p.name?.toLowerCase() === name)
  return mine.find((p) => p.status === 'active' && monthlyName(p)) ?? mine.find((p) => monthlyName(p)) ?? mine[0]
}

export type PlanScheduleOptions = QuoteOptions & ScheduleFlags & { cwd?: string }

export async function runPlanSchedule(repo: string | undefined, opts: PlanScheduleOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const command = `npx sekura@latest plan schedule ${repository}`
  await ready(async () => {
    let plan: Plan | undefined
    if (!opts.confirm) {
      plan = await planFor(key, repository)
      if (!plan || !monthlyName(plan)) throw new Exit(EXIT.error, `${repository} has no monthly plan to schedule. To start one: npx sekura@latest plan start ${repository}`)
    }
    const agreed = await quoteSchedule(opts,
      async () => (plan ? { repository, schedule: await scheduleFor(plan.tier ?? plan.plan, opts, command) } : { repository }),
      (args) => confirmQuote({
        op: 'quoteSchedule',
        args,
        fetch: () => tools.quoteSchedule(key, args as { repository: string; schedule: Schedule }),
        flags: opts,
        command,
        question: `Change the schedule for ${repository}?`,
        sayQuote: (text) => sayText(text, repository),
      }))
    if (agreed.kind !== 'agreed') return
    const outcome = await startWithPayment(key, agreed.confirmOperation, agreed.confirmArguments, { quoteId: agreed.quoteId, browser: opts.browser })
    if (outcome.kind === 'started') {
      if (opts.json) printJson(outcome.data)
      else sayText(outcome.text, repository)
      return
    }
    await afterStart(key, outcome, { what: `The new schedule for ${repository}`, repository, watch: false, json: opts.json })
  }, { repository })
}

export type PlanChangeOptions = QuoteOptions & ScheduleFlags & { to?: string; cwd?: string }

/**
 * Move a repository between Weekly and More frequently (Sudhir, 29 November
 * 2026: "add plan changes to cli and coding tool"). Quoted first like every
 * change that can charge: an upgrade charges the difference for the rest of
 * the month now, a downgrade nothing until the renewal. The two plans run on
 * different schedules, so the new plan's schedule is asked for (or taken from
 * --weekday/--every/--on-demand) with the change.
 */
export async function runPlanChange(repo: string | undefined, opts: PlanChangeOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const command = `npx sekura@latest plan change ${repository}`
  await ready(async () => {
    let to: TierId | null = null
    let toName = 'the other plan'
    if (!opts.confirm) {
      const plan = await planFor(key, repository)
      if (!plan || !monthlyName(plan)) throw new Exit(EXIT.error, `${repository} has no monthly plan to change. To start one: npx sekura@latest plan start ${repository}`)
      const now = tierOf(plan.tier === 'pro' ? 'pro' : 'always')
      to = opts.to ? tierOf(opts.to) : now === 'pro' ? 'always' : 'pro'
      if (to === now) throw new Exit(EXIT.error, `${repository} is already on ${monthlyName(plan)}. To change when it scans: npx sekura@latest plan schedule ${repository}`)
      toName = to === 'pro' ? 'More frequently' : 'Weekly'
      if (!flagged(opts) && interactive()) say(`  ${toName} scans ${to === 'pro' ? 'every one to three days' : 'once a week'}. Choose its schedule:`)
    }
    const agreed = await quoteSchedule(opts,
      async () => (to ? { repository, tier: to, schedule: await scheduleFor(to, opts, command) } : { repository }),
      (args) => confirmQuote({
        op: 'quotePlanChange',
        args,
        fetch: () => tools.quotePlanChange(key, args as { repository: string; tier: string; schedule?: Schedule }),
        flags: opts,
        command,
        question: `Move ${repository} to ${toName}?`,
        sayQuote: (text) => sayText(text, repository),
      }))
    if (agreed.kind !== 'agreed') return
    const outcome = await startWithPayment(key, agreed.confirmOperation, agreed.confirmArguments, { quoteId: agreed.quoteId, browser: opts.browser })
    if (outcome.kind === 'started') {
      if (opts.json) printJson(outcome.data)
      else sayText(outcome.text, repository)
      return
    }
    await afterStart(key, outcome, { what: `The plan change for ${repository}`, repository, watch: false, json: opts.json })
  }, { repository })
}

export type PlanRunOptions = QuoteOptions & FollowFlags & { cwd?: string }

export async function runPlanRun(repo: string | undefined, opts: PlanRunOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const args = { repository }
  await ready(async () => {
    const agreed = await confirmQuote({
      op: 'quoteRunNow',
      args,
      fetch: () => tools.quoteRunNow(key, args),
      flags: opts,
      command: `npx sekura@latest plan run ${repository}`,
      question: `Start a scan of ${repository} now?`,
      sayQuote: (text) => sayText(text, repository),
    })
    if (agreed.kind !== 'agreed') return
    const outcome = await startWithPayment(key, agreed.confirmOperation, agreed.confirmArguments, { quoteId: agreed.quoteId, browser: opts.browser })
    await afterStart(key, outcome, { what: `The scan of ${repository}`, repository, watch: opts.watch, report: opts.report, output: opts.output, json: opts.json })
  }, { repository })
}

export type PlanCancelOptions = QuoteOptions & { cwd?: string }

export async function runPlanCancel(repo: string | undefined, opts: PlanCancelOptions = {}): Promise<void> {
  const key = requireKey()
  const repository = resolveRepository(repo, opts.cwd)
  const args = { repository }
  await ready(async () => {
    const agreed = await confirmQuote({
      op: 'previewCancelPlan',
      args,
      fetch: () => tools.previewCancelPlan(key, args),
      flags: opts,
      command: `npx sekura@latest plan cancel ${repository}`,
      question: `Cancel the plan for ${repository}?`,
      sayQuote: (text) => sayText(text, repository),
      nothing: 'Nothing was cancelled.',
    })
    if (agreed.kind !== 'agreed') return
    const reply = await call<Cancelled>(key, agreed.confirmOperation, withoutConfirm(agreed.confirmArguments as Json))
    if (opts.json) printJson(reply.data)
    else sayText(reply.text, repository)
  }, { repository })
}

const REPO_ARG = 'owner/repo; the default is your saved repository, then this folder\'s GitHub remote'

const start = withFollowOptions(withScheduleOptions(withQuoteOptions(new Command('start')
  .description('Start a monthly plan for one repository: Weekly or More frequently. Shows the quote, asks, then starts the plan and its first scan.')
  .argument('[repo]', REPO_ARG)
  .option('--tier <tier>', 'weekly (Weekly) or frequent (More frequently)', 'weekly'))))
  .action(async (repo: string | undefined, opts: PlanStartOptions) => { await runPlanStart(repo, opts) })

const schedule = withScheduleOptions(withQuoteOptions(new Command('schedule')
  .description('Change when a monthly plan scans: shows the change, asks, then applies it.')
  .argument('[repo]', REPO_ARG)))
  .action(async (repo: string | undefined, opts: PlanScheduleOptions) => { await runPlanSchedule(repo, opts) })

const change = withScheduleOptions(withQuoteOptions(new Command('change')
  .description('Move a repository to the other monthly plan, up to More frequently or down to Weekly: shows the change and what it costs, asks, then applies it.')
  .argument('[repo]', REPO_ARG)
  .option('--to <plan>', 'weekly (Weekly) or frequent (More frequently); the default is the plan it is not on')))
  .action(async (repo: string | undefined, opts: PlanChangeOptions) => { await runPlanChange(repo, opts) })

const run = withFollowOptions(withQuoteOptions(new Command('run')
  .description('Start a monthly plan\'s scan now, within the plan\'s run limit: shows what it does, asks, then starts.')
  .argument('[repo]', REPO_ARG)))
  .action(async (repo: string | undefined, opts: PlanRunOptions) => { await runPlanRun(repo, opts) })

const cancel = withQuoteOptions(new Command('cancel')
  .description('Cancel a monthly plan: shows what cancelling does and when it ends, then asks.')
  .argument('[repo]', REPO_ARG))
  .action(async (repo: string | undefined, opts: PlanCancelOptions) => { await runPlanCancel(repo, opts) })

export const planCommand = new Command('plan')
  .description('Start, change, schedule, run or cancel a monthly plan for a repository. sekura plans lists them.')
  .addCommand(start)
  .addCommand(change)
  .addCommand(schedule)
  .addCommand(run)
  .addCommand(cancel)
