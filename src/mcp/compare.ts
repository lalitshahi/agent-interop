import fs from 'node:fs';
import { abs, deepEqual, isLink, plural } from '../fsutil.js';
import type { Ctx, Finding } from '../types.js';
import { isObject, type Json, type Rendered, type Server } from './source.js';

export interface TargetSpec {
  agent: string;
  file: string;
  managed: string[];
  render(server: Server): Rendered;
}

interface Item {
  name: string;
  entry: Json;
  onCreate?: Json;
}

export interface Comparison {
  /** Servers the target can express. */
  expressible: number;
  inSync: string[];
  add: Item[];
  update: Item[];
  skipped: { name: string; reason: string }[];
  targetOnly: string[];
}

/** `.mcp.json` wins for every server it names; only managed keys are compared. */
export function compare(servers: Server[], existing: Json, target: TargetSpec): Comparison {
  const out: Comparison = { expressible: 0, inSync: [], add: [], update: [], skipped: [], targetOnly: [] };
  const names = new Set(servers.map((s) => s.name));
  for (const server of servers) {
    const rendered = target.render(server);
    if ('skip' in rendered) {
      out.skipped.push({ name: server.name, reason: rendered.skip });
      continue;
    }
    out.expressible++;
    const item: Item = { name: server.name, entry: rendered.entry, ...(rendered.onCreate ? { onCreate: rendered.onCreate } : {}) };
    const current = existing[server.name];
    if (!isObject(current)) out.add.push(item);
    else if (target.managed.every((key) => deepEqual(current[key], rendered.entry[key]))) out.inSync.push(server.name);
    else out.update.push(item);
  }
  out.targetOnly = Object.keys(existing).filter((name) => !names.has(name));
  return out;
}

export function findingsFor(
  result: Comparison,
  target: TargetSpec,
  fileExists: boolean,
  existingCount: number,
  nextContent: string,
): Finding[] {
  const base = { section: 'mcp' as const, path: target.file };
  const findings: Finding[] = [];
  const changed = [...result.add, ...result.update].map((r) => r.name);

  if (changed.length > 0) {
    const seen = `${target.agent} sees ${result.inSync.length} of ${result.expressible}`;
    const differs = result.update.length > 0 ? `; differs from .mcp.json: ${result.update.map((r) => r.name).join(', ')}` : '';
    findings.push({
      ...base,
      kind: 'gap',
      status: fileExists ? plural(existingCount, 'server') : 'missing',
      detail: seen + differs,
      actions: [
        {
          type: 'write',
          path: target.file,
          content: nextContent,
          summary: `${changed.join(', ')} from .mcp.json`,
        },
      ],
    });
  } else if (result.expressible > 0) {
    findings.push({
      ...base,
      kind: 'ok',
      status: plural(result.inSync.length, 'server'),
      detail: `${target.agent} matches .mcp.json`,
      actions: [],
    });
  }
  for (const s of result.skipped) {
    findings.push({ ...base, kind: 'note', status: 'skipped', detail: `${s.name}: ${s.reason}`, actions: [] });
  }
  if (result.targetOnly.length > 0) {
    findings.push({
      ...base,
      kind: 'note',
      status: 'extra',
      detail: `not in .mcp.json: ${result.targetOnly.join(', ')}`,
      actions: [],
    });
  }
  return findings;
}

/**
 * A config file that is a link belongs to something else (a dotfiles folder,
 * a shared file, even .mcp.json itself). Writing through it would change that
 * other file, so it is reported and left alone.
 */
export function linkedConfig(ctx: Ctx, file: string): Finding[] | undefined {
  const p = abs(ctx, file);
  if (!isLink(p)) return undefined;
  return [
    {
      section: 'mcp',
      kind: 'note',
      path: file,
      status: 'link',
      detail: `links to ${fs.readlinkSync(p)}; not checked or changed`,
      actions: [],
    },
  ];
}
