import fs from 'node:fs';
import path from 'node:path';
import { abs, lexists, makeLink, movePath } from './fsutil.js';
import { instructionUnits } from './instructions.js';
import { homeMcpUnit, mcpUnits } from './mcp/index.js';
import { skillsUnits } from './skills.js';
import type { Action, Ctx, Finding, Unit } from './types.js';

export interface Done {
  action: Action;
  /** What happened, or what would happen in a dry run. */
  text: string;
}

export interface Result {
  findings: Finding[];
  done: Done[];
  exitCode: 0 | 1 | 2;
}

export function units(ctx: Ctx): Unit[] {
  return ctx.global ? [...skillsUnits(ctx), homeMcpUnit] : [...skillsUnits(ctx), ...instructionUnits(ctx), ...mcpUnits(ctx)];
}

function safeScan(unit: Unit, ctx: Ctx): Finding[] {
  try {
    return unit.scan(ctx);
  } catch (err) {
    const [section, name] = unit.id.split(':');
    return [
      {
        section: section as Finding['section'],
        kind: 'error',
        path: name ?? unit.id,
        status: 'failed',
        detail: (err as Error).message,
        actions: [],
      },
    ];
  }
}

export const scanAll = (ctx: Ctx): Finding[] => units(ctx).flatMap((u) => safeScan(u, ctx));

function describe(action: Action, verbs: Record<Action['type'] | 'fallback', string>, usedFallback = false): string {
  switch (action.type) {
    case 'link':
      return usedFallback
        ? `${verbs.fallback}  ${action.path} (imports ${action.target})`
        : `${verbs.link}  ${action.path} -> ${action.target}`;
    case 'move':
      return `${verbs.move}  ${action.from} -> ${action.to}`;
    case 'remove':
      return `${verbs.remove}  ${action.path} (${action.why})`;
    case 'write':
      return `${verbs.write}  ${action.path} (${action.summary})`;
  }
}

const PAST = { link: 'linked ', move: 'moved  ', remove: 'removed', write: 'wrote  ', fallback: 'wrote  ' };
const FUTURE = { link: 'would link  ', move: 'would move  ', remove: 'would remove', write: 'would write ', fallback: 'would write ' };

function execute(action: Action, ctx: Ctx): string {
  switch (action.type) {
    case 'link': {
      const how = makeLink(ctx, abs(ctx, action.path), abs(ctx, action.target), action.dir, action.fallback);
      return describe(action, PAST, how === 'fallback');
    }
    case 'move':
      movePath(abs(ctx, action.from), abs(ctx, action.to));
      break;
    case 'remove': {
      const p = abs(ctx, action.path);
      const st = fs.lstatSync(p);
      if (st.isDirectory() && !action.recursive) fs.rmdirSync(p);
      else if (st.isDirectory()) fs.rmSync(p, { recursive: true });
      else fs.unlinkSync(p);
      break;
    }
    case 'write': {
      const p = abs(ctx, action.path);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, action.content);
      break;
    }
  }
  return describe(action, PAST);
}

/**
 * Puts moved files back when a later step of the same fix failed, so a failed
 * link never leaves an agent without the files it had. Empties `completed`.
 */
function rollBack(completed: Done[], ctx: Ctx): boolean {
  let undone = false;
  for (const { action } of completed.splice(0).reverse()) {
    if (action.type !== 'move') continue;
    try {
      movePath(abs(ctx, action.to), abs(ctx, action.from));
      undone = true;
      // Drop the folder the move created, if it is empty again.
      try {
        fs.rmdirSync(path.dirname(abs(ctx, action.to)));
      } catch {
        // Not empty, or not ours: leave it.
      }
    } catch {
      // Leave it where it is; the rescan reports the real state.
    }
  }
  return undone;
}

function exitCode(findings: Finding[]): 0 | 1 | 2 {
  if (findings.some((f) => f.kind === 'conflict' || f.kind === 'error')) return 2;
  return findings.some((f) => f.kind === 'gap') ? 1 : 0;
}

export function run(ctx: Ctx, opts: { fix: boolean; dryRun: boolean }): Result {
  if (!lexists(ctx.base)) throw new Error(`${ctx.base} does not exist`);
  if (opts.dryRun || !opts.fix) {
    const findings = scanAll(ctx);
    const done = opts.dryRun
      ? findings.flatMap((f) => f.actions.map((action) => ({ action, text: describe(action, FUTURE) })))
      : [];
    return { findings, done, exitCode: exitCode(findings) };
  }

  const done: Done[] = [];
  const failures: Finding[] = [];
  // Each unit is scanned right before its actions run, so later units see earlier changes.
  // A second pass lets earlier units react to what later ones did (for example
  // linking .claude/skills once another agent's skills created .agents/skills).
  const tried = new Set<string>();
  for (let pass = 0; pass < 3; pass++) {
    const before = done.length;
    for (const unit of units(ctx)) {
      for (const finding of safeScan(unit, ctx)) {
        // Never repeat a step: if it did not stick the first time, it will not now.
        const keys = finding.actions.map((a) => JSON.stringify(a));
        if (keys.length > 0 && keys.every((k) => tried.has(k))) continue;
        keys.forEach((k) => tried.add(k));
        const completed: Done[] = [];
        for (const action of finding.actions) {
          try {
            completed.push({ action, text: execute(action, ctx) });
          } catch (err) {
            const undone = rollBack(completed, ctx);
            failures.push({
              ...finding,
              kind: 'error',
              status: 'fix failed',
              detail: `${(err as Error).message}${undone ? '; moved files were put back' : ''}`,
              actions: [],
            });
            break;
          }
        }
        done.push(...completed);
      }
    }
    if (done.length === before || failures.length > 0) break;
  }
  const findings = [...scanAll(ctx), ...failures];
  return { findings, done, exitCode: exitCode(findings) };
}
