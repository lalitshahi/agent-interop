import fs from 'node:fs';
import { parse } from 'jsonc-parser';
import { abs, isFile, lexists, linkState, samePlace, sameTree } from './fsutil.js';
import type { Action, Ctx, Finding, Unit } from './types.js';

export const CANONICAL_INSTRUCTIONS = 'AGENTS.md';
const CANONICAL_READERS = 'Codex, Cursor, VS Code Copilot';

interface InstructionFile {
  agent: string;
  file: string;
  /** Content written when a file symlink cannot be created. */
  fallback?: string;
  /** A real file matching this already pulls in AGENTS.md. */
  importLine?: RegExp;
  /** The agent reads AGENTS.md itself when its own file is absent. */
  readsCanonical?: string;
  conflictAdvice: string;
  /** Paths that show the folder uses this agent. */
  own: string[];
}

/** Paths that show some agent is in use, beyond the instruction files themselves. */
const AGENT_SIGNS = ['.claude', 'CLAUDE.md', '.gemini', 'GEMINI.md', '.cursor', '.codex', '.agents', '.github/skills', '.github/copilot-instructions.md'];

/** True when the folder shows an agent other than the one that owns `spec`. */
const othersInUse = (ctx: Ctx, spec: InstructionFile): boolean =>
  ctx.all || AGENT_SIGNS.some((p) => !spec.own.includes(p) && lexists(abs(ctx, p)));

const CLAUDE: InstructionFile = {
  agent: 'Claude Code',
  file: 'CLAUDE.md',
  fallback: '@AGENTS.md\n',
  importLine: /^@(?:\.\/)?AGENTS\.md[ \t]*$/m,
  readsCanonical: 'Claude Code 2.1.277+ reads AGENTS.md itself',
  conflictAdvice:
    'differs from AGENTS.md, so Claude Code ignores AGENTS.md. Merge them, or add a line "@AGENTS.md" to CLAUDE.md',
  own: ['.claude', 'CLAUDE.md'],
};

const GEMINI: InstructionFile = {
  agent: 'Gemini CLI',
  file: 'GEMINI.md',
  conflictAdvice: 'differs from AGENTS.md. Merge them by hand',
  own: ['.gemini', 'GEMINI.md'],
};

const read = (p: string): string => fs.readFileSync(p, 'utf8');

function scanCanonical(ctx: Ctx): Finding[] {
  if (!isFile(abs(ctx, CANONICAL_INSTRUCTIONS))) return [];
  return [
    { section: 'instructions', kind: 'ok', path: CANONICAL_INSTRUCTIONS, status: 'found', detail: CANONICAL_READERS, actions: [] },
  ];
}

function scanFile(ctx: Ctx, spec: InstructionFile): Finding[] {
  const f = abs(ctx, spec.file);
  const a = abs(ctx, CANONICAL_INSTRUCTIONS);
  const canonicalExists = isFile(a);
  const state = linkState(f, a);
  const base = { section: 'instructions' as const, path: spec.file };
  const link: Action = {
    type: 'link',
    path: spec.file,
    target: CANONICAL_INSTRUCTIONS,
    dir: false,
    ...(spec.fallback !== undefined ? { fallback: spec.fallback } : {}),
  };

  if (state === 'linked') {
    return [{ ...base, kind: 'ok', status: 'linked', detail: `${spec.agent} sees the same instructions`, actions: [] }];
  }
  if (state === 'missing') {
    if (!canonicalExists) return [];
    if (spec.readsCanonical) {
      return [{ ...base, kind: 'ok', status: 'not needed', detail: spec.readsCanonical, actions: [] }];
    }
    return [{ ...base, kind: 'gap', status: 'missing', detail: `${spec.agent} sees no instructions`, actions: [link] }];
  }
  if (state === 'elsewhere') {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: `links to ${fs.readlinkSync(f)}, not ${CANONICAL_INSTRUCTIONS}; left alone`,
        actions: [],
      },
    ];
  }
  if (state === 'broken') {
    if (!canonicalExists) {
      return [{ ...base, kind: 'note', status: 'broken link', detail: `${CANONICAL_INSTRUCTIONS} does not exist`, actions: [] }];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: 'broken link',
        detail: `${spec.agent} sees no instructions`,
        actions: [{ type: 'remove', path: spec.file, why: 'broken link' }, link],
      },
    ];
  }

  if (!isFile(f)) {
    return [{ ...base, kind: 'error', status: 'not a file', detail: 'expected an instruction file', actions: [] }];
  }
  if (!canonicalExists) {
    if (lexists(a)) {
      return [{ ...base, kind: 'error', status: 'blocked', detail: `${CANONICAL_INSTRUCTIONS} exists but is not a file`, actions: [] }];
    }
    // With no other agent in sight, a lone instruction file is not a problem to fix.
    if (!othersInUse(ctx, spec)) {
      return [{ ...base, kind: 'note', status: 'found', detail: `only ${spec.agent} reads it; fine if that is the only agent you use`, actions: [] }];
    }
    return [
      {
        ...base,
        kind: 'gap',
        status: 'found',
        detail: `only ${spec.agent} reads it`,
        actions: [{ type: 'move', from: spec.file, to: CANONICAL_INSTRUCTIONS }, link],
      },
    ];
  }
  // AGENTS.md may itself be a link to this file. Then both names are one file.
  if (samePlace(f, a)) {
    return [{ ...base, kind: 'ok', status: 'shared', detail: `same file as ${CANONICAL_INSTRUCTIONS}, through a link`, actions: [] }];
  }
  if (spec.importLine?.test(read(f))) {
    return [{ ...base, kind: 'ok', status: 'imports AGENTS.md', detail: `${spec.agent} sees the same instructions`, actions: [] }];
  }
  if (sameTree(f, a)) {
    return [
      {
        ...base,
        kind: 'gap',
        status: 'duplicate',
        detail: `a separate copy of ${CANONICAL_INSTRUCTIONS}`,
        actions: [{ type: 'remove', path: spec.file, why: `identical copy of ${CANONICAL_INSTRUCTIONS}` }, link],
      },
    ];
  }
  return [{ ...base, kind: 'conflict', status: 'conflict', detail: spec.conflictAdvice, actions: [] }];
}

/** Claude Code also accepts .claude/CLAUDE.md; handled when there is no root CLAUDE.md. */
function scanClaude(ctx: Ctx): Finding[] {
  const alt = '.claude/CLAUDE.md';
  if (lexists(abs(ctx, CLAUDE.file)) || !isFile(abs(ctx, alt))) return scanFile(ctx, CLAUDE);
  const base = { section: 'instructions' as const, path: alt, actions: [] };
  if (/^@\.\.\/AGENTS\.md[ \t]*$/m.test(read(abs(ctx, alt)))) {
    return [{ ...base, kind: 'ok', status: 'imports AGENTS.md', detail: 'Claude Code sees the same instructions' }];
  }
  if (isFile(abs(ctx, CANONICAL_INSTRUCTIONS))) {
    return [
      {
        ...base,
        kind: 'conflict',
        status: 'conflict',
        detail: 'Claude Code reads this file and ignores AGENTS.md. Add a line "@../AGENTS.md" to it',
      },
    ];
  }
  return [{ ...base, kind: 'note', status: 'found', detail: 'only Claude Code reads it' }];
}

function geminiListsCanonical(ctx: Ctx): boolean {
  try {
    const settings = parse(read(abs(ctx, '.gemini/settings.json')), [], { allowTrailingComma: true }) as
      | { context?: { fileName?: unknown } }
      | undefined;
    const name = settings?.context?.fileName;
    return name === CANONICAL_INSTRUCTIONS || (Array.isArray(name) && name.includes(CANONICAL_INSTRUCTIONS));
  } catch {
    return false;
  }
}

function scanGemini(ctx: Ctx): Finding[] {
  if (isFile(abs(ctx, CANONICAL_INSTRUCTIONS)) && geminiListsCanonical(ctx)) {
    return [
      {
        section: 'instructions',
        kind: 'ok',
        path: '.gemini/settings.json',
        status: 'lists AGENTS.md',
        detail: 'Gemini CLI sees the same instructions',
        actions: [],
      },
    ];
  }
  return scanFile(ctx, GEMINI);
}

export function instructionUnits(ctx: Ctx): Unit[] {
  if (ctx.global) return [];
  const units: Unit[] = [
    { id: 'instructions:canonical', scan: scanCanonical },
    { id: 'instructions:claude', scan: scanClaude },
  ];
  if (ctx.all || lexists(abs(ctx, '.gemini')) || lexists(abs(ctx, GEMINI.file))) {
    units.push({ id: 'instructions:gemini', scan: scanGemini });
  }
  return units;
}
