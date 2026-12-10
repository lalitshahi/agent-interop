import fs from 'node:fs';
import path from 'node:path';
import { JUNK, abs, isDir, isLink, lexists, linkState, othersInUse, overlaps, plural, samePlace, sameTree } from './fsutil.js';
import type { Action, Ctx, Finding, Unit } from './types.js';

export const CANONICAL_SKILLS = '.agents/skills';
const CANONICAL_READERS = 'Codex, Cursor, Gemini CLI';

interface SkillsDir {
  id: string;
  agent: string;
  dir: string;
  /** Paths that show the folder uses this agent. */
  own: string[];
  /**
   * The agent also reads .agents/skills itself. Its own folder is then merged
   * into .agents/skills and removed, with no link left behind.
   */
  native?: boolean;
  active(ctx: Ctx): boolean;
}

const DIRS: SkillsDir[] = [
  { id: 'claude', agent: 'Claude Code', dir: '.claude/skills', own: ['.claude', 'CLAUDE.md'], active: () => true },
  {
    id: 'copilot',
    agent: 'VS Code Copilot',
    dir: '.github/skills',
    own: ['.github/skills', '.github/copilot-instructions.md'],
    active: (ctx) =>
      !ctx.global &&
      (ctx.all ||
        ['.github/skills', '.github/copilot-instructions.md', '.vscode'].some((p) => lexists(abs(ctx, p)))),
  },
  {
    id: 'copilot-home',
    agent: 'VS Code Copilot',
    dir: '.copilot/skills',
    own: ['.copilot'],
    active: (ctx) => ctx.global && (ctx.all || lexists(abs(ctx, '.copilot'))),
  },
  { id: 'gemini', agent: 'Gemini CLI', dir: '.gemini/skills', own: ['.gemini', 'GEMINI.md'], native: true, active: () => true },
  { id: 'cursor', agent: 'Cursor', dir: '.cursor/skills', own: ['.cursor'], native: true, active: () => true },
];

/** Folders that hold a SKILL.md; falls back to counting folders. */
export function countSkills(dir: string): number {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return 0;
  }
  const dirs = entries.filter((e) => isDir(path.join(dir, e)));
  const withSkill = dirs.filter((e) => fs.existsSync(path.join(dir, e, 'SKILL.md')));
  return withSkill.length > 0 ? withSkill.length : dirs.length;
}

function scanCanonical(ctx: Ctx): Finding[] {
  const c = abs(ctx, CANONICAL_SKILLS);
  if (!isDir(c)) return [];
  return [
    {
      section: 'skills',
      kind: 'ok',
      path: CANONICAL_SKILLS,
      status: plural(countSkills(c), 'skill'),
      detail: CANONICAL_READERS,
      actions: [],
    },
  ];
}

function scanDir(ctx: Ctx, spec: SkillsDir): Finding[] {
  const d = abs(ctx, spec.dir);
  const c = abs(ctx, CANONICAL_SKILLS);
  const canonicalExists = isDir(c);
  const state = linkState(d, c);
  const link: Action = { type: 'link', path: spec.dir, target: CANONICAL_SKILLS, dir: true };
  /** What replaces the agent's own folder once its skills live in .agents/skills. */
  const after: Action[] = spec.native ? [] : [link];
  const base = { section: 'skills' as const, path: spec.dir };

  if (state === 'linked') {
    return [{ ...base, kind: 'ok', status: 'linked', detail: `${spec.agent} sees the same skills`, actions: [] }];
  }
  if (state === 'missing') {
    if (!canonicalExists || spec.native) return [];
    const n = countSkills(c);
    return [
      { ...base, kind: 'gap', status: 'missing', detail: `${spec.agent} sees 0 of ${plural(n, 'skill')}`, actions: [link] },
    ];
  }
  if (state === 'elsewhere') {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: `links to ${fs.readlinkSync(d)}, not ${CANONICAL_SKILLS}; left alone`,
        actions: [],
      },
    ];
  }
  if (state === 'broken') {
    if (!canonicalExists) {
      return [{ ...base, kind: 'note', status: 'broken link', detail: `${CANONICAL_SKILLS} does not exist`, actions: [] }];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: 'broken link',
        detail: `${spec.agent} sees 0 skills`,
        actions: [{ type: 'remove', path: spec.dir, why: 'broken link' }, ...after],
      },
    ];
  }

  if (!isDir(d)) {
    return [{ ...base, kind: 'error', status: 'not a folder', detail: 'expected a folder of skills', actions: [] }];
  }
  const n = countSkills(d);
  if (!canonicalExists) {
    const parent = abs(ctx, CANONICAL_SKILLS.split('/')[0]!);
    const blocker = lexists(c) ? CANONICAL_SKILLS : lexists(parent) && !isDir(parent) ? '.agents' : undefined;
    if (blocker) {
      return [{ ...base, kind: 'error', status: 'blocked', detail: `${blocker} exists but is not a folder`, actions: [] }];
    }
    // Nothing to share, or nobody to share it with: not a problem to fix.
    if (n === 0) return [];
    if (!othersInUse(ctx, spec.own)) {
      return [
        {
          ...base,
          kind: 'note',
          status: plural(n, 'skill'),
          detail: `only ${spec.agent} sees them; fine if that is the only agent you use`,
          actions: [],
        },
      ];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: plural(n, 'skill'),
        detail: `only ${spec.agent} sees them`,
        actions: [{ type: 'move', from: spec.dir, to: CANONICAL_SKILLS }, ...after],
      },
    ];
  }

  // The two names may already be one folder (for example .agents/skills is a
  // link to .claude/skills). Then there is nothing to merge and nothing to delete.
  if (samePlace(d, c)) {
    return [{ ...base, kind: 'ok', status: 'shared', detail: `same folder as ${CANONICAL_SKILLS}, through a link`, actions: [] }];
  }
  if (overlaps(d, c)) {
    return [{ ...base, kind: 'conflict', status: 'conflict', detail: `overlaps ${CANONICAL_SKILLS} through a link; left alone`, actions: [] }];
  }

  const entries = fs.readdirSync(d).sort();
  if (spec.native && entries.every((entry) => JUNK.has(entry))) return [];
  const linkedTo = (entry: string): boolean =>
    isLink(path.join(d, entry)) && samePlace(path.join(d, entry), path.join(c, entry));
  // Some tools link each skill on its own instead of the whole folder. Keep that style.
  const perSkill = !spec.native && entries.some(linkedTo);
  const entryLink = (entry: string): Action => ({
    type: 'link',
    path: `${spec.dir}/${entry}`,
    target: `${CANONICAL_SKILLS}/${entry}`,
    dir: true,
  });

  const actions: Action[] = [];
  const conflicts: string[] = [];
  const crossLinked: string[] = [];
  for (const entry of entries) {
    const from = `${spec.dir}/${entry}`;
    const to = `${CANONICAL_SKILLS}/${entry}`;
    if (JUNK.has(entry)) {
      if (!perSkill) actions.push({ type: 'remove', path: from, why: 'system file' });
    } else if (linkedTo(entry)) {
      if (!perSkill) crossLinked.push(entry);
    } else if (!lexists(abs(ctx, to))) {
      actions.push({ type: 'move', from, to });
      if (perSkill && isDir(abs(ctx, from))) actions.push(entryLink(entry));
    } else if (overlaps(abs(ctx, from), abs(ctx, to))) crossLinked.push(entry);
    else if (sameTree(abs(ctx, from), abs(ctx, to))) {
      actions.push({ type: 'remove', path: from, why: `identical copy of ${to}`, recursive: true });
      if (perSkill) actions.push(entryLink(entry));
    } else conflicts.push(entry);
  }
  if (crossLinked.length > 0) {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: `overlaps ${CANONICAL_SKILLS} through links (${crossLinked.join(', ')}); left alone`,
        actions: [],
      },
    ];
  }
  if (conflicts.length > 0) {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: `differs from ${CANONICAL_SKILLS}: ${conflicts.join(', ')}`,
        actions: [],
      },
    ];
  }
  if (perSkill) {
    const unlinked = fs
      .readdirSync(c)
      .sort()
      .filter((entry) => isDir(path.join(c, entry)) && !lexists(path.join(d, entry)));
    for (const entry of unlinked) actions.push(entryLink(entry));
    if (actions.length === 0) {
      return [{ ...base, kind: 'ok', status: 'linked', detail: `skill by skill; ${spec.agent} sees the same skills`, actions: [] }];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: 'partly linked',
        detail: `linked skill by skill; ${plural(actions.filter((a) => a.type === 'link').length, 'skill')} not linked yet`,
        actions,
      },
    ];
  }
  actions.push({ type: 'remove', path: spec.dir, why: 'now empty' }, ...after);
  return [
    {
      ...base,
      kind: 'gap',
      status: plural(n, 'skill'),
      detail: spec.native ? `only ${spec.agent} sees them; ${CANONICAL_SKILLS} is where it shares` : `separate from ${CANONICAL_SKILLS}`,
      actions,
    },
  ];
}

export function skillsUnits(ctx: Ctx): Unit[] {
  const units: Unit[] = [{ id: 'skills:canonical', scan: scanCanonical }];
  for (const spec of DIRS) {
    if (spec.active(ctx)) units.push({ id: `skills:${spec.id}`, scan: (c) => scanDir(c, spec) });
  }
  return units;
}
