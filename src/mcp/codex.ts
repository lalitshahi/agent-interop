import fs from 'node:fs';
import { parse, stringify } from 'smol-toml';
import { abs, deepEqual, lexists, plural, splitBom } from '../fsutil.js';
import type { Ctx, Finding, Unit } from '../types.js';
import { compare, findingsFor, linkedConfig, type TargetSpec } from './compare.js';
import { hasRef, isObject, readSource, unsupported as whyUnsupported, type Json, type Rendered, type Server } from './source.js';

const NAME = '[A-Za-z_][A-Za-z0-9_]*';
const WHOLE_REF = new RegExp(`^\\$\\{(${NAME})\\}$`);
const BEARER_REF = new RegExp(`^Bearer \\$\\{(${NAME})\\}$`);

/**
 * Codex has no `${NAME}` expansion. Three patterns have a Codex equivalent;
 * a server using any other reference is skipped.
 */
function render(s: Server): Rendered {
  if (s.kind === 'other' || s.kind === 'sse') {
    return { skip: s.kind === 'sse' ? 'type "sse" is not supported by Codex (stdio and HTTP only)' : whyUnsupported(s) };
  }
  const unsupported = { skip: 'uses a ${NAME} reference Codex cannot express' };
  if (s.kind === 'stdio') {
    if ([s.command!, ...(s.args ?? [])].some(hasRef)) return unsupported;
    const env: Record<string, string> = {};
    const envVars: string[] = [];
    for (const [key, value] of Object.entries(s.env ?? {})) {
      if (value === `\${${key}}`) envVars.push(key);
      else if (hasRef(value)) return unsupported;
      else env[key] = value;
    }
    return {
      entry: {
        command: s.command,
        ...(s.args ? { args: s.args } : {}),
        ...(envVars.length > 0 ? { env_vars: envVars } : {}),
        ...(Object.keys(env).length > 0 ? { env } : {}),
      },
    };
  }
  if (hasRef(s.url!)) return unsupported;
  const headers: Record<string, string> = {};
  const envHeaders: Record<string, string> = {};
  let bearer: string | undefined;
  for (const [key, value] of Object.entries(s.headers ?? {})) {
    const bearerMatch = key.toLowerCase() === 'authorization' ? BEARER_REF.exec(value) : null;
    const whole = WHOLE_REF.exec(value);
    if (bearerMatch) bearer = bearerMatch[1];
    else if (whole) envHeaders[key] = whole[1]!;
    else if (hasRef(value)) return unsupported;
    else headers[key] = value;
  }
  return {
    entry: {
      url: s.url,
      ...(bearer ? { bearer_token_env_var: bearer } : {}),
      ...(Object.keys(headers).length > 0 ? { http_headers: headers } : {}),
      ...(Object.keys(envHeaders).length > 0 ? { env_http_headers: envHeaders } : {}),
    },
  };
}

export const CODEX: TargetSpec & { marker: string } = {
  agent: 'Codex',
  file: '.codex/config.toml',
  marker: '.codex',
  managed: ['command', 'args', 'env', 'env_vars', 'url', 'http_headers', 'env_http_headers', 'bearer_token_env_var'],
  render,
};

function renderBlock(name: string, entry: Json): string {
  return stringify({ mcp_servers: { [name]: entry } })
    .split('\n')
    .filter((line) => line.trim() !== '[mcp_servers]')
    .join('\n')
    .trim();
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Line ranges [start, end) of every table belonging to one server. */
function blockRanges(lines: string[], name: string): [number, number][] {
  const n = escapeRe(name);
  const header = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*(?:${n}|"${n}"|'${n}')\\s*(?:\\.[^\\]]*)?\\]\\s*(?:#.*)?$`);
  const anyHeader = /^\s*\[/;
  const ranges: [number, number][] = [];
  for (let i = 0; i < lines.length; ) {
    if (!header.test(lines[i]!)) {
      i++;
      continue;
    }
    let end = i + 1;
    while (end < lines.length && !anyHeader.test(lines[end]!)) end++;
    const next = end;
    // Comments and blank lines directly above the next table belong to it.
    while (end - 1 > i && /^\s*(#.*)?$/.test(lines[end - 1]!)) end--;
    ranges.push([i, end]);
    i = next;
  }
  return ranges;
}

const eolOf = (text: string): string => (text.includes('\r\n') ? '\r\n' : '\n');

function replaceBlock(text: string, name: string, block: string): string | undefined {
  const eol = eolOf(text);
  const lines = text.split(/\r?\n/);
  const ranges = blockRanges(lines, name);
  if (ranges.length === 0) return undefined;
  for (const [start, end] of [...ranges].reverse()) lines.splice(start, end - start);
  lines.splice(ranges[0]![0], 0, ...block.split('\n'));
  return lines.join(eol);
}

function appendBlock(text: string, block: string): string {
  const eol = eolOf(text);
  const body = block.split('\n').join(eol);
  return text.trim() === '' ? `${body}${eol}` : `${text.trimEnd()}${eol}${eol}${body}${eol}`;
}

const without = (doc: Json, names: string[]): Json => {
  const servers = { ...(isObject(doc.mcp_servers) ? doc.mcp_servers : {}) };
  for (const name of names) delete servers[name];
  return { ...doc, mcp_servers: servers };
};

function scanCodex(ctx: Ctx): Finding[] {
  const source = readSource(ctx);
  if (source.error) return [];
  const file = abs(ctx, CODEX.file);
  const base = { section: 'mcp' as const, path: CODEX.file };
  const unreadable = (detail: string): Finding[] => [
    { ...base, kind: 'error', status: 'unreadable', detail: `${detail}; left untouched`, actions: [] },
  ];

  const linked = linkedConfig(ctx, CODEX.file);
  if (linked) return linked;

  const fileExists = lexists(file);
  const { bom, body: text } = splitBom(fileExists ? fs.readFileSync(file, 'utf8') : '');
  let doc: Json;
  try {
    doc = parse(text) as Json;
  } catch {
    return unreadable('not valid TOML');
  }
  if (doc.mcp_servers !== undefined && !isObject(doc.mcp_servers)) return unreadable('unexpected shape');
  const existing = (doc.mcp_servers as Json | undefined) ?? {};
  const existingCount = Object.keys(existing).length;

  if (!source.exists) {
    if (existingCount === 0) return [];
    return [{ ...base, kind: 'note', status: plural(existingCount, 'server'), detail: 'no .mcp.json to compare with', actions: [] }];
  }

  const result = compare(source.servers, existing, CODEX);
  let next = text;
  const expected: Json = {};
  for (const item of result.add) {
    expected[item.name] = item.entry;
    next = appendBlock(next, renderBlock(item.name, item.entry));
  }
  for (const item of result.update) {
    const current = existing[item.name] as Json;
    const kept = Object.fromEntries(Object.entries(current).filter(([key]) => !CODEX.managed.includes(key)));
    const merged = { ...item.entry, ...kept };
    expected[item.name] = merged;
    const replaced = replaceBlock(next, item.name, renderBlock(item.name, merged));
    if (replaced === undefined) return unreadable(`"${item.name}" is written in a form this tool cannot edit`);
    next = replaced;
  }

  const changed = Object.keys(expected);
  if (changed.length > 0) {
    // Refuse to write unless the edit changed exactly the intended servers.
    let after: Json;
    try {
      after = parse(next) as Json;
    } catch {
      return unreadable('could not edit safely');
    }
    const servers = isObject(after.mcp_servers) ? after.mcp_servers : {};
    const intended = changed.every((name) => deepEqual(servers[name], expected[name]));
    if (!intended || !deepEqual(without(doc, changed), without(after, changed))) {
      return unreadable('could not edit safely');
    }
  }
  return findingsFor(result, CODEX, fileExists, existingCount, bom + next);
}

export function codexUnit(ctx: Ctx): Unit | undefined {
  if (!ctx.all && !lexists(abs(ctx, CODEX.marker))) return undefined;
  return { id: 'mcp:codex', scan: scanCodex };
}
