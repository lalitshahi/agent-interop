import fs from 'node:fs';
import { parse } from 'jsonc-parser';
import { abs, isFile, lexists, linkState, othersInUse, samePlace, sameTree } from './fsutil.js';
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

/** Text with fenced code blocks and inline code removed: an @import there does not count. */
const prose = (text: string): string => text.replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, '').replace(/`[^`\n]*`/g, '');

/** A regex for an `@path` mention of AGENTS.md, as Claude Code imports them. */
const importOf = (rel: string): RegExp =>
  new RegExp(`(?:^|[\\s(])@(?:\\./)?${rel.replace(/[.\\/]/g, '\\$&')}(?=$|[\\s.,;:)])`, 'm');

const CLAUDE: InstructionFile = {
  agent: 'Claude Code',
  file: 'CLAUDE.md',
  fallback: '@AGENTS.md\n',
  importLine: importOf('AGENTS.md'),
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
  const findings: Finding[] = [
    { section: 'instructions', kind: 'ok', path: CANONICAL_INSTRUCTIONS, status: 'found', detail: CANONICAL_READERS, actions: [] },
  ];
  // macOS and Windows ignore case; Linux, where teammates and CI may run, does not.
  const actual = fs.readdirSync(ctx.base).find((n) => n.toLowerCase() === CANONICAL_INSTRUCTIONS.toLowerCase());
  if (actual !== undefined && actual !== CANONICAL_INSTRUCTIONS) {
    findings.push({
      section: 'instructions',
      kind: 'note',
      path: actual,
      status: 'check name',
      detail: `agents look for ${CANONICAL_INSTRUCTIONS} in capitals; on Linux this file is not found`,
      actions: [],
    });
  }
  return findings;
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
  const blank = (p: string): boolean => read(p).trim() === '';
  if (canonicalExists && !samePlace(f, a)) {
    // An empty file on either side holds nothing to merge.
    if (blank(f)) {
      return [
        {
          ...base,
          kind: 'gap',
          status: 'empty',
          detail: `${spec.agent} reads this empty file instead of ${CANONICAL_INSTRUCTIONS}`,
          actions: [{ type: 'remove', path: spec.file, why: 'empty file' }, link],
        },
      ];
    }
    if (blank(a) && !fs.lstatSync(a).isSymbolicLink()) {
      return [
        {
          ...base,
          kind: 'gap',
          status: 'found',
          detail: `${CANONICAL_INSTRUCTIONS} is empty; only ${spec.agent} has instructions`,
          actions: [
            { type: 'remove', path: CANONICAL_INSTRUCTIONS, why: 'empty file' },
            { type: 'move', from: spec.file, to: CANONICAL_INSTRUCTIONS },
            link,
          ],
        },
      ];
    }
  }
  if (!canonicalExists) {
    if (lexists(a)) {
      return [{ ...base, kind: 'error', status: 'blocked', detail: `${CANONICAL_INSTRUCTIONS} exists but is not a file`, actions: [] }];
    }
    // With no other agent in sight, a lone instruction file is not a problem to fix.
    if (!othersInUse(ctx, spec.own)) {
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
  if (spec.importLine?.test(prose(read(f)))) {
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

const CLAUDE_INNER: InstructionFile = {
  ...CLAUDE,
  file: '.claude/CLAUDE.md',
  fallback: '@../AGENTS.md\n',
  importLine: importOf('../AGENTS.md'),
  conflictAdvice: 'Claude Code reads this file and ignores AGENTS.md. Merge them, or add a line "@../AGENTS.md" to it',
};

/** Claude Code also accepts .claude/CLAUDE.md; handled when there is no root CLAUDE.md. */
function scanClaude(ctx: Ctx): Finding[] {
  const inner = lexists(abs(ctx, CLAUDE_INNER.file)) && !lexists(abs(ctx, CLAUDE.file));
  return scanFile(ctx, inner ? CLAUDE_INNER : CLAUDE);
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
