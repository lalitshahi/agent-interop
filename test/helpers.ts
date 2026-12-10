import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { run, type Result } from '../src/run.js';
import type { Ctx, Finding } from '../src/types.js';

/** Creates a temp folder. Values are file contents; `{ link }` makes a symlink; a path ending in `/` is a folder. */
export function repo(files: Record<string, string | { link: string }> = {}): string {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-interop-')));
  for (const [rel, value] of Object.entries(files)) {
    const p = path.join(root, rel);
    if (rel.endsWith('/')) {
      fs.mkdirSync(p, { recursive: true });
      continue;
    }
    fs.mkdirSync(path.dirname(p), { recursive: true });
    if (typeof value === 'string') fs.writeFileSync(p, value);
    else fs.symlinkSync(value.link, p);
  }
  return root;
}

export const ctx = (base: string, extra: Partial<Ctx> = {}): Ctx => ({
  base,
  global: false,
  all: false,
  platform: 'darwin',
  ...extra,
});

export const check = (base: string, extra: Partial<Ctx> = {}): Result => run(ctx(base, extra), { fix: false, dryRun: false });
export const fix = (base: string, extra: Partial<Ctx> = {}): Result => run(ctx(base, extra), { fix: true, dryRun: false });

export const at = (r: Result, p: string): Finding[] => r.findings.filter((f) => f.path === p);
export const kindAt = (r: Result, p: string): string[] => at(r, p).map((f) => f.kind);

export const read = (root: string, rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8');
export const isLink = (root: string, rel: string): boolean => fs.lstatSync(path.join(root, rel)).isSymbolicLink();
export const exists = (root: string, rel: string): boolean => fs.existsSync(path.join(root, rel));

/** Every file path and content under root, for "nothing changed" assertions. */
export function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const name of fs.readdirSync(dir).sort()) {
      const p = path.join(dir, name);
      const rel = path.relative(root, p);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) out[rel] = `-> ${fs.readlinkSync(p)}`;
      else if (st.isDirectory()) {
        out[`${rel}/`] = '';
        walk(p);
      } else out[rel] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return out;
}
