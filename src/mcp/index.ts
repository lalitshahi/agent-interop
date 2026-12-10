import fs from 'node:fs';
import { parse as parseToml } from 'smol-toml';
import { abs, lexists, plural } from '../fsutil.js';
import type { Ctx, Finding, Unit } from '../types.js';
import { codexUnit } from './codex.js';
import { CURSOR, GEMINI, jsonTargetUnit } from './json-target.js';
import { SOURCE_FILE, isObject, parseJsonc, readSource } from './source.js';

function scanSource(ctx: Ctx): Finding[] {
  const source = readSource(ctx);
  const base = { section: 'mcp' as const, path: SOURCE_FILE, actions: [] };
  if (!source.exists) return [];
  if (source.error) return [{ ...base, kind: 'error', status: 'unreadable', detail: `${source.error}; nothing compared` }];
  const findings: Finding[] = [
    { ...base, kind: 'ok', status: plural(source.servers.length, 'server'), detail: 'Claude Code' },
  ];
  for (const server of source.servers) {
    if (server.kind === 'other' && server.url && !server.type) {
      findings.push({ ...base, kind: 'note', status: 'check', detail: `${server.name}: has a url but no "type", so Claude Code treats it as stdio` });
    }
    if (server.kind !== 'other' && server.extraKeys.length > 0) {
      findings.push({ ...base, kind: 'note', status: 'not copied', detail: `${server.name}: ${server.extraKeys.join(', ')} stay in .mcp.json only` });
    }
  }
  return findings;
}

function scanVsCode(ctx: Ctx): Finding[] {
  const legacy = '.vscode/mcp.json';
  if (!readSource(ctx).exists && !lexists(abs(ctx, legacy))) return [];
  return [
    {
      section: 'mcp',
      kind: 'note',
      path: lexists(abs(ctx, legacy)) ? legacy : '.vscode',
      status: 'not managed',
      detail: 'VS Code reads .mcp.json when chat.mcp.workspaceRootConfig.enabled is on',
      actions: [],
    },
  ];
}

export function mcpUnits(ctx: Ctx): Unit[] {
  const units: (Unit | undefined)[] = [
    { id: 'mcp:source', scan: scanSource },
    jsonTargetUnit(ctx, CURSOR),
    codexUnit(ctx),
    jsonTargetUnit(ctx, GEMINI),
    lexists(abs(ctx, '.vscode')) ? { id: 'mcp:vscode', scan: scanVsCode } : undefined,
  ];
  return units.filter((u): u is Unit => u !== undefined);
}

const HOME_FILES: { file: string; agent: string; count(text: string): number }[] = [
  { file: '.claude.json', agent: 'Claude Code', count: (t) => jsonCount(t, 'mcpServers') },
  { file: '.cursor/mcp.json', agent: 'Cursor', count: (t) => jsonCount(t, 'mcpServers') },
  {
    file: '.codex/config.toml',
    agent: 'Codex',
    count: (t) => {
      const servers = (parseToml(t) as Record<string, unknown>).mcp_servers;
      return isObject(servers) ? Object.keys(servers).length : 0;
    },
  },
  { file: '.gemini/settings.json', agent: 'Gemini CLI', count: (t) => jsonCount(t, 'mcpServers') },
];

function jsonCount(text: string, key: string): number {
  const { value } = parseJsonc(text);
  const servers = isObject(value) ? value[key] : undefined;
  return isObject(servers) ? Object.keys(servers).length : 0;
}

/** Home-folder MCP is report-only: there is no neutral source file to copy from. */
function scanHome(ctx: Ctx): Finding[] {
  const findings: Finding[] = [];
  for (const spec of HOME_FILES) {
    let count = 0;
    try {
      count = spec.count(fs.readFileSync(abs(ctx, spec.file), 'utf8'));
    } catch {
      continue;
    }
    if (count > 0) {
      findings.push({
        section: 'mcp',
        kind: 'note',
        path: spec.file,
        status: plural(count, 'server'),
        detail: `${spec.agent}; home-folder MCP is report-only`,
        actions: [],
      });
    }
  }
  return findings;
}

export const homeMcpUnit: Unit = { id: 'mcp:home', scan: scanHome };
