import fs from 'node:fs';
import { applyEdits, modify } from 'jsonc-parser';
import { abs, deepEqual, lexists, plural, splitBom } from '../fsutil.js';
import type { Ctx, Finding, Unit } from '../types.js';
import { compare, findingsFor, linkedConfig } from './compare.js';
import {
  REF,
  hasDefaultRef,
  isObject,
  parseJsonc,
  readSource,
  strings,
  unsupported,
  type Json,
  type Rendered,
  type Server,
} from './source.js';

export interface JsonTarget {
  id: string;
  agent: string;
  file: string;
  /** Folder whose presence means the repo uses this agent. */
  marker: string;
  managed: string[];
  /** Keys written on creation that must be reset when a server is rewritten. */
  transportKeys?: string[];
  render(server: Server): Rendered;
}

const mapValues = (o: Record<string, string> | undefined, f: (s: string) => string) =>
  o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, f(v)])) : undefined;

const compact = (o: Json): Json => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));

export const CURSOR: JsonTarget = {
  id: 'cursor',
  agent: 'Cursor',
  file: '.cursor/mcp.json',
  marker: '.cursor',
  managed: ['command', 'args', 'env', 'url', 'headers'],
  transportKeys: ['type'],
  render(s) {
    if (s.kind === 'other') return { skip: unsupported(s) };
    if (strings(s).some(hasDefaultRef)) return { skip: 'uses a ${NAME:-default} value, which Cursor cannot express' };
    const t = (v: string) => v.replace(REF, (_m, name: string) => `\${env:${name}}`);
    if (s.kind === 'stdio') {
      return {
        entry: compact({ command: t(s.command!), args: s.args?.map(t), env: mapValues(s.env, t) }),
        onCreate: { type: 'stdio' },
      };
    }
    return { entry: compact({ url: t(s.url!), headers: mapValues(s.headers, t) }) };
  },
};

export const GEMINI: JsonTarget = {
  id: 'gemini',
  agent: 'Gemini CLI',
  file: '.gemini/settings.json',
  marker: '.gemini',
  managed: ['command', 'args', 'env', 'url', 'httpUrl', 'headers'],
  render(s) {
    if (s.kind === 'other') return { skip: unsupported(s) };
    if (s.kind === 'stdio') return { entry: compact({ command: s.command, args: s.args, env: s.env }) };
    return { entry: compact({ [s.kind === 'http' ? 'httpUrl' : 'url']: s.url, headers: s.headers }) };
  },
};

const formatFor = (text: string) => ({
  formattingOptions: { insertSpaces: !/^\t/m.test(text), tabSize: 2, eol: text.includes('\r\n') ? '\r\n' : '\n' },
});

function scanTarget(ctx: Ctx, target: JsonTarget): Finding[] {
  const source = readSource(ctx);
  if (source.error) return [];
  const file = abs(ctx, target.file);
  const base = { section: 'mcp' as const, path: target.file };

  const linked = linkedConfig(ctx, target.file);
  if (linked) return linked;

  let text = '';
  let bom = '';
  let existing: Json = {};
  const fileExists = lexists(file);
  if (fileExists) {
    ({ bom, body: text } = splitBom(fs.readFileSync(file, 'utf8')));
    if (text.trim() !== '') {
      const { value, error } = parseJsonc(text);
      if (error || !isObject(value) || (value.mcpServers !== undefined && !isObject(value.mcpServers))) {
        return [{ ...base, kind: 'error', status: 'unreadable', detail: `${error ?? 'unexpected shape'}; left untouched`, actions: [] }];
      }
      existing = (value.mcpServers as Json | undefined) ?? {};
    }
  }

  const existingCount = Object.keys(existing).length;
  if (!source.exists) {
    if (existingCount === 0) return [];
    return [{ ...base, kind: 'note', status: plural(existingCount, 'server'), detail: 'no .mcp.json to compare with', actions: [] }];
  }

  const result = compare(source.servers, existing, target);
  let next = text.trim() === '' ? '' : text;
  if (result.add.length + result.update.length > 0) {
    if (next === '') {
      const servers = Object.fromEntries(result.add.map((r) => [r.name, { ...r.onCreate, ...r.entry }]));
      next = `${JSON.stringify({ mcpServers: servers }, null, 2)}\n`;
    } else {
      const FORMAT = formatFor(next);
      for (const r of result.add) {
        next = applyEdits(next, modify(next, ['mcpServers', r.name], { ...r.onCreate, ...r.entry }, FORMAT));
      }
      for (const r of result.update) {
        const current = existing[r.name] as Json;
        for (const key of target.managed) {
          if (deepEqual(current[key], r.entry[key])) continue;
          next = applyEdits(next, modify(next, ['mcpServers', r.name, key], r.entry[key], FORMAT));
        }
        // Keys that only make sense for one transport must follow a change of transport.
        const fixed = r.onCreate ?? {};
        for (const key of new Set([...Object.keys(fixed), ...(target.transportKeys ?? [])])) {
          if (deepEqual(current[key], fixed[key])) continue;
          next = applyEdits(next, modify(next, ['mcpServers', r.name, key], fixed[key], FORMAT));
        }
      }
    }
  }
  return findingsFor(result, target, fileExists, existingCount, bom + next);
}

export function jsonTargetUnit(ctx: Ctx, target: JsonTarget): Unit | undefined {
  if (!ctx.all && !lexists(abs(ctx, target.marker))) return undefined;
  return { id: `mcp:${target.id}`, scan: (c) => scanTarget(c, target) };
}
