// The plan: what `init` would do on this machine for the tools the person
// chose, built once and shown before anything is written, then applied
// step by step. `status` and `uninstall` read the same plan, so the three
// commands cannot disagree about where Sekura lives.

import { existsSync } from 'node:fs'
import { TOOLS, home, pickTarget, toolById, type Target, type Tool } from './catalogue.js'
import { apply, describe, has, remove, type Outcome } from './writers.js'
import { guidanceFiles, hasGuidance, removeGuidance, removeSkill, skillPaths, writeGuidance, writeSkill } from './skill.js'

export type Scope = 'user' | 'project'

export type Step =
  | { kind: 'tool'; tool: Tool; target: Target }
  | { kind: 'skill'; path: string }
  | { kind: 'guidance'; path: string }

export type Plan = { scope: Scope; root: string; steps: Step[]; skipped: { tool: Tool; why: string }[] }

export function detectTools(cwd = process.cwd()): Tool[] {
  const h = home()
  return TOOLS.filter((t) => t.detect(h, cwd))
}

/** `key`, when given, is written into each user-scope entry that can carry
 *  one (catalogue.ts); project scope never carries it. */
export function buildPlan(opts: { tools: string[]; scope: Scope; skill: boolean; cwd?: string; key?: string | null }): Plan {
  const cwd = opts.cwd ?? process.cwd()
  const root = opts.scope === 'user' ? home() : cwd
  const steps: Step[] = []
  const skipped: { tool: Tool; why: string }[] = []
  for (const id of opts.tools) {
    const tool = toolById(id)
    if (!tool) throw new Error(`Unknown tool '${id.replace(/^tools-/, '')}'. Use one or more of: ${TOOLS.map((t) => t.id.replace('tools-', '')).join(', ')}`)
    const targets = opts.scope === 'user' ? tool.user(home(), opts.key ?? undefined) : tool.project?.(cwd)
    if (!targets) { skipped.push({ tool, why: 'has no project-level configuration; run with --scope user' }); continue }
    const target = pickTarget(targets)
    if (!target) { skipped.push({ tool, why: 'its command is not on PATH' }); continue }
    steps.push({ kind: 'tool', tool, target })
  }
  if (opts.skill) {
    // Each skill copy only for a chosen tool that reads it (sekura-cli#1):
    // ~/.claude/skills for Claude Code, ~/.agents/skills for the others.
    // Choosing Claude Code alone wrote the shared .agents copy as well.
    const claude = opts.tools.includes('tools-claude')
    const others = opts.tools.some((t) => t !== 'tools-claude')
    for (const p of skillPaths(root, claude, opts.scope, others)) steps.push({ kind: 'skill', path: p })
    if (opts.scope === 'project') for (const p of guidanceFiles(cwd)) steps.push({ kind: 'guidance', path: p })
  }
  return { scope: opts.scope, root, steps, skipped }
}

export function describeStep(s: Step, dryRun = false): string {
  const verb = dryRun ? 'would ' : ''
  switch (s.kind) {
    case 'tool': return `${s.tool.name}: ${describe(s.target, dryRun)}`
    case 'skill': return `skill: ${verb}write ${s.path}`
    case 'guidance': return `guidance: ${verb}add a marked Sekura section to ${s.path}`
  }
}

/** "~/.claude.json", not "/Users/jams/.claude.json": a plan line is read, not run. */
export const tilde = (p: string): string => { const h = home(); return p === h ? '~' : p.startsWith(`${h}/`) ? `~${p.slice(h.length)}` : p }

/** One plain line per step for the review (sekura-cli#1, 29 November 2026).
 *  The review printed each tool's raw JSON entry, key placeholder and all,
 *  which a first-time person cannot use; describeStep keeps that detail for
 *  --dry-run. */
export function planLine(s: Step): string {
  switch (s.kind) {
    case 'tool': {
      const t = s.target
      const how = t.kind === 'command' ? `add Sekura with the ${t.bin} command` : t.kind === 'link' ? t.note : `add Sekura to ${tilde(t.path)}`
      return `${s.tool.name}: ${how}`
    }
    case 'skill': return `Skill: ${tilde(s.path)}`
    case 'guidance': return `Guidance: a Sekura section in ${tilde(s.path)}`
  }
}

/** What uninstall will take out, as the person reads it before agreeing:
 *  the file or the tool's command, and each skill file by its full path.
 *  Until 0.4.2 this was describeStep cut at its first colon, which left the
 *  two skill files reading "skill" and "skill" with no path. */
export function removalLabel(s: Step): string {
  switch (s.kind) {
    case 'tool': {
      const t = s.target
      const where = t.kind === 'command' ? `runs ${t.bin} ${t.remove.join(' ')}` : t.kind === 'link' ? 'its command is not on PATH, so nothing is removed here' : t.path
      return `${s.tool.name}: ${where}`
    }
    case 'skill': return `skill: ${s.path}`
    case 'guidance': return `guidance: the marked Sekura section in ${s.path}`
  }
}

export function applyStep(s: Step): Outcome {
  switch (s.kind) {
    case 'tool': return apply(s.target)
    case 'skill': return writeSkill(s.path)
    case 'guidance': return writeGuidance(s.path)
  }
}

export function removeStep(s: Step): Outcome {
  switch (s.kind) {
    case 'tool': return remove(s.target)
    case 'skill': return removeSkill(s.path)
    case 'guidance': return removeGuidance(s.path)
  }
}

export function stepPresent(s: Step): boolean | 'unknown' {
  switch (s.kind) {
    case 'tool': return has(s.target)
    case 'skill': return existsSync(s.path)
    case 'guidance': return hasGuidance(s.path)
  }
}
