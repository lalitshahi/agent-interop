import fs from 'node:fs';
import path from 'node:path';
import { abs, isDir, lexists, linkState, overlaps, plural, samePlace, sameTree } from './fsutil.js';
import type { Action, Ctx, Finding, Unit } from './types.js';

export const CANONICAL_SKILLS = '.agents/skills';
const CANONICAL_READERS = 'Codex, Cursor, Gemini CLI';

interface SkillsDir {
  id: string;
  agent: string;
  dir: string;
  active(ctx: Ctx): boolean;
}

const DIRS: SkillsDir[] = [
  { id: 'claude', agent: 'Claude Code', dir: '.claude/skills', active: () => true },
  {
    id: 'copilot',
    agent: 'VS Code Copilot',
    dir: '.github/skills',
    active: (ctx) =>
      !ctx.global &&
      (ctx.all ||
        ['.github/skills', '.github/copilot-instructions.md', '.vscode'].some((p) => lexists(abs(ctx, p)))),
  },
  {
    id: 'copilot-home',
    agent: 'VS Code Copilot',
    dir: '.copilot/skills',
    active: (ctx) => ctx.global && (ctx.all || lexists(abs(ctx, '.copilot'))),
  },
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
  const base = { section: 'skills' as const, path: spec.dir };

  if (state === 'linked') {
    return [{ ...base, kind: 'ok', status: 'linked', detail: `${spec.agent} sees the same skills`, actions: [] }];
  }
  if (state === 'missing') {
    if (!canonicalExists) return [];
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
        actions: [{ type: 'remove', path: spec.dir, why: 'broken link' }, link],
      },
    ];
  }

  if (!isDir(d)) {
    return [{ ...base, kind: 'error', status: 'not a folder', detail: 'expected a folder of skills', actions: [] }];
  }
  const n = countSkills(d);
  if (!canonicalExists) {
    if (lexists(c)) {
      return [{ ...base, kind: 'error', status: 'blocked', detail: `${CANONICAL_SKILLS} exists but is not a folder`, actions: [] }];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: plural(n, 'skill'),
        detail: `only ${spec.agent} sees them`,
        actions: [{ type: 'move', from: spec.dir, to: CANONICAL_SKILLS }, link],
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

  const actions: Action[] = [];
  const conflicts: string[] = [];
  const crossLinked: string[] = [];
  for (const entry of fs.readdirSync(d).sort()) {
    const from = `${spec.dir}/${entry}`;
    const to = `${CANONICAL_SKILLS}/${entry}`;
    if (!lexists(abs(ctx, to))) actions.push({ type: 'move', from, to });
    else if (overlaps(abs(ctx, from), abs(ctx, to))) crossLinked.push(entry);
    else if (sameTree(abs(ctx, from), abs(ctx, to))) {
      actions.push({ type: 'remove', path: from, why: `identical copy of ${to}`, recursive: true });
    } else conflicts.push(entry);
  }
  if (crossLinked.length > 0) {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: `linked skill by skill with ${CANONICAL_SKILLS} (${crossLinked.join(', ')}); left alone`,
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
  actions.push({ type: 'remove', path: spec.dir, why: 'now empty' }, link);
  return [
    {
      ...base,
      kind: 'gap',
      status: plural(n, 'skill'),
      detail: `separate from ${CANONICAL_SKILLS}`,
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
