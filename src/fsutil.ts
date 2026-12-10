import fs from 'node:fs';
import path from 'node:path';
import type { Ctx } from './types.js';

export type LinkState = 'missing' | 'linked' | 'broken' | 'elsewhere' | 'real';

export const abs = (ctx: Ctx, rel: string): string => path.join(ctx.base, ...rel.split('/'));

export function lexists(p: string): boolean {
  try {
    fs.lstatSync(p);
    return true;
  } catch {
    return false;
  }
}

export function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/**
 * How `p` relates to `target`.
 * - linked: a symlink or junction that resolves to target
 * - broken: a link that points nowhere, or the small text stub git leaves
 *   when it checks out a symlink without symlink support
 * - elsewhere: a working link to something other than target
 * - real: an ordinary file or folder
 */
export function linkState(p: string, target: string): LinkState {
  let st: fs.Stats;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 'missing';
  }
  if (st.isSymbolicLink()) {
    let real: string;
    try {
      real = fs.realpathSync(p);
    } catch {
      return 'broken';
    }
    try {
      return real === fs.realpathSync(target) ? 'linked' : 'elsewhere';
    } catch {
      return 'elsewhere';
    }
  }
  if (st.isFile() && st.size > 0 && st.size < 1024) {
    const text = fs.readFileSync(p, 'utf8').trim();
    const rel = path.relative(path.dirname(p), target).split(path.sep).join('/');
    if (text === rel || text === `./${rel}`) return 'broken';
  }
  return 'real';
}

/** Files the operating system drops into folders; never worth a conflict. */
export const JUNK = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

export function isLink(p: string): boolean {
  try {
    return fs.lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Paths that show some coding agent is in use in a folder. */
const AGENT_SIGNS = [
  '.claude', 'CLAUDE.md', '.gemini', 'GEMINI.md', '.cursor', '.grok', '.codex', '.agents', '.copilot',
  '.github/skills', '.github/copilot-instructions.md',
];

/** The folder itself, plus its parents up to the top of the git repository it sits in. */
function scopeDirs(ctx: Ctx): string[] {
  if (ctx.global) return [ctx.base];
  const dirs: string[] = [];
  let dir = path.resolve(ctx.base);
  for (;;) {
    dirs.push(dir);
    if (lexists(path.join(dir, '.git'))) return dirs;
    const parent = path.dirname(dir);
    if (parent === dir) return [ctx.base];
    dir = parent;
  }
}

/**
 * True when the folder (or the repository around it) shows an agent other than
 * the one that owns the `own` paths. A lone agent has nothing to share with.
 */
export function othersInUse(ctx: Ctx, own: string[]): boolean {
  if (ctx.all) return true;
  return scopeDirs(ctx).some((dir) =>
    AGENT_SIGNS.some((sign) => !own.includes(sign) && lexists(path.join(dir, ...sign.split('/')))),
  );
}

/** Creates the link. Returns 'fallback' when the fallback file was written instead. */
export function makeLink(
  ctx: Ctx,
  p: string,
  target: string,
  dir: boolean,
  fallback?: string,
): 'link' | 'fallback' {
  const symlink = ctx.symlink ?? fs.symlinkSync;
  fs.mkdirSync(path.dirname(p), { recursive: true });
  if (dir && ctx.platform === 'win32') {
    // Junctions need no admin rights, but must be absolute.
    symlink(target, p, 'junction');
    return 'link';
  }
  const rel = path.relative(path.dirname(p), target);
  try {
    symlink(rel, p, dir ? 'dir' : 'file');
    return 'link';
  } catch (err) {
    if (fallback === undefined) throw err;
    fs.writeFileSync(p, fallback);
    return 'fallback';
  }
}

/** True when both paths resolve to the same place, or one sits inside the other. */
export function overlaps(a: string, b: string): boolean {
  try {
    const ra = fs.realpathSync(a);
    const rb = fs.realpathSync(b);
    return ra === rb || ra.startsWith(rb + path.sep) || rb.startsWith(ra + path.sep);
  } catch {
    return false;
  }
}

export const samePlace = (a: string, b: string): boolean => {
  try {
    return fs.realpathSync(a) === fs.realpathSync(b);
  } catch {
    return false;
  }
};

/**
 * True when two files, or two folder trees, are separate copies with identical
 * contents and executable bits. Never true for two names of the same thing:
 * callers delete one side on the strength of this.
 */
export function sameTree(a: string, b: string): boolean {
  if (overlaps(a, b)) return false;
  let sa: fs.Stats;
  let sb: fs.Stats;
  try {
    sa = fs.statSync(a);
    sb = fs.statSync(b);
  } catch {
    return false;
  }
  if (sa.isDirectory() && sb.isDirectory()) {
    const ea = fs.readdirSync(a).filter((n) => !JUNK.has(n)).sort();
    const eb = fs.readdirSync(b).filter((n) => !JUNK.has(n)).sort();
    if (ea.length !== eb.length || ea.some((name, i) => name !== eb[i])) return false;
    return ea.every((name) => sameTree(path.join(a, name), path.join(b, name)));
  }
  if (sa.isFile() && sb.isFile()) {
    if ((sa.mode & 0o111) !== (sb.mode & 0o111)) return false;
    return sa.size === sb.size && fs.readFileSync(a).equals(fs.readFileSync(b));
  }
  return false;
}

export function movePath(from: string, to: string): void {
  if (lexists(to)) throw new Error(`${to} already exists`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EXDEV') throw err;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true });
    fs.rmSync(from, { recursive: true });
  }
}

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  }
  const oa = a as Record<string, unknown>;
  const ob = b as Record<string, unknown>;
  const ka = Object.keys(oa).filter((k) => oa[k] !== undefined);
  const kb = Object.keys(ob).filter((k) => ob[k] !== undefined);
  return ka.length === kb.length && ka.every((k) => deepEqual(oa[k], ob[k]));
}

/** Splits off a UTF-8 byte-order mark so parsers accept the text and writes can restore it. */
export function splitBom(text: string): { bom: string; body: string } {
  return text.startsWith('\uFEFF') ? { bom: '\uFEFF', body: text.slice(1) } : { bom: '', body: text };
}

export const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
