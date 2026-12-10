import fs from 'node:fs';
import { parse, type ParseError } from 'jsonc-parser';
import { abs, splitBom } from '../fsutil.js';
import type { Ctx } from '../types.js';

export const SOURCE_FILE = '.mcp.json';

export interface Server {
  name: string;
  kind: 'stdio' | 'http' | 'sse' | 'other';
  /** The `type` value as written, for messages. */
  type?: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  headers?: Record<string, string>;
  /** Keys this tool does not carry over to other agents (cwd, timeout, ...). */
  extraKeys: string[];
}

const KNOWN_KEYS = ['type', 'command', 'args', 'env', 'url', 'headers'];

/** Why a server of kind 'other' cannot be copied. */
export const unsupported = (s: Server): string =>
  s.type !== undefined ? `type "${s.type}" is not supported` : s.url ? 'has a url but no "type"' : 'has no "command" or "url"';

export interface Source {
  exists: boolean;
  error?: string;
  servers: Server[];
}

export type Json = Record<string, unknown>;

export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Parses JSON that may contain comments and trailing commas. */
export function parseJsonc(text: string): { value: unknown; error?: string } {
  const errors: ParseError[] = [];
  const value = parse(splitBom(text).body, errors, { allowTrailingComma: true }) as unknown;
  return errors.length > 0 ? { value, error: 'not valid JSON' } : { value };
}

function stringMap(v: unknown): Record<string, string> | undefined {
  if (!isObject(v)) return undefined;
  const entries = Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string');
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}

function normalise(name: string, raw: Json): Server {
  const type = typeof raw.type === 'string' ? raw.type : undefined;
  const command = typeof raw.command === 'string' ? raw.command : undefined;
  const url = typeof raw.url === 'string' ? raw.url : undefined;
  let kind: Server['kind'] = 'other';
  if ((type === 'stdio' || type === undefined) && command) kind = 'stdio';
  else if ((type === 'http' || type === 'sse') && url) kind = type;
  const args = Array.isArray(raw.args) ? raw.args.filter((a): a is string => typeof a === 'string') : undefined;
  const env = stringMap(raw.env);
  const headers = stringMap(raw.headers);
  return {
    name,
    kind,
    ...(type !== undefined ? { type } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(args && args.length > 0 ? { args } : {}),
    ...(env ? { env } : {}),
    ...(url !== undefined ? { url } : {}),
    ...(headers ? { headers } : {}),
    extraKeys: Object.keys(raw).filter((k) => !KNOWN_KEYS.includes(k)),
  };
}

export function readSource(ctx: Ctx): Source {
  let text: string;
  try {
    text = fs.readFileSync(abs(ctx, SOURCE_FILE), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { exists: false, servers: [] };
    return { exists: true, error: (err as Error).message, servers: [] };
  }
  const { value, error } = parseJsonc(text);
  if (error) return { exists: true, error, servers: [] };
  if (!isObject(value)) return { exists: true, error: 'not a JSON object', servers: [] };
  const servers = isObject(value.mcpServers) ? value.mcpServers : {};
  return {
    exists: true,
    servers: Object.entries(servers)
      .filter((e): e is [string, Json] => isObject(e[1]))
      .map(([name, raw]) => normalise(name, raw)),
  };
}

/** `${NAME}` and `${NAME:-default}` references, as Claude Code expands them. */
export const REF = /\$\{([A-Za-z_][A-Za-z0-9_]*)(:-[^}]*)?\}/g;
export const hasRef = (s: string): boolean => s.includes('${');
export const hasDefaultRef = (s: string): boolean => [...s.matchAll(REF)].some((m) => m[2] !== undefined);

/** Every string value a server definition carries. */
export function strings(s: Server): string[] {
  return [
    ...(s.command ? [s.command] : []),
    ...(s.args ?? []),
    ...Object.values(s.env ?? {}),
    ...(s.url ? [s.url] : []),
    ...Object.values(s.headers ?? {}),
  ];
}

/** Result of translating one server for one agent. */
export type Rendered = { entry: Json; onCreate?: Json } | { skip: string };
