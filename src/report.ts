import { plural } from './fsutil.js';
import type { Result } from './run.js';
import type { Finding, Kind, Section } from './types.js';

const TITLES: Record<Section, string> = { skills: 'Skills', instructions: 'Instructions', mcp: 'MCP servers' };
const MARKS: Record<Kind, string> = { ok: '✓', gap: '✗', conflict: '!', note: '·', error: '!' };
const COLOURS: Record<Kind, string> = { ok: '32', gap: '31', conflict: '33', note: '2', error: '31' };

export interface RenderOptions {
  colour: boolean;
  global: boolean;
  fix: boolean;
  dryRun: boolean;
}

const count = (findings: Finding[], kind: Kind) => findings.filter((f) => f.kind === kind).length;

function summary(findings: Finding[], opts: RenderOptions): string {
  if (findings.length === 0) {
    return opts.global ? 'No agent skills or MCP servers found in your home folder.' : 'Nothing agent-related found in this folder.';
  }
  const gaps = count(findings, 'gap');
  const conflicts = count(findings, 'conflict');
  const errors = count(findings, 'error');
  const parts: string[] = [];
  if (gaps > 0) parts.push(plural(gaps, 'gap'));
  if (conflicts > 0) parts.push(plural(conflicts, 'conflict'));
  if (errors > 0) parts.push(plural(errors, 'error'));
  if (parts.length === 0) return 'No gaps. Every agent here sees the same thing.';
  const lines = [`${parts.join(', ')}.`];
  if (gaps > 0 && !opts.fix) lines.push(opts.dryRun ? 'Run with --fix to make these changes.' : 'Run with --fix to close the gaps.');
  if (conflicts > 0) lines.push('Conflicts need your decision; --fix leaves them alone.');
  return lines.join(' ');
}

export function renderText(result: Result, opts: RenderOptions): string {
  const paint = (code: string, s: string) => (opts.colour ? `\x1b[${code}m${s}\x1b[0m` : s);
  const show = (p: string) => (opts.global ? `~/${p}` : p);
  const out: string[] = [];

  if (result.done.length > 0) {
    // A folder of 200 skills should not print 200 lines.
    const moves = result.done.filter((d) => d.action.type === 'move');
    const hidden = new Set(moves.length > 12 ? moves.slice(8) : []);
    let noted = false;
    for (const d of result.done) {
      if (!hidden.has(d)) out.push(`  ${d.text}`);
      else if (!noted) {
        out.push(`  ...      and ${hidden.size} more moved the same way`);
        noted = true;
      }
    }
    out.push('');
  }

  const pathWidth = Math.max(0, ...result.findings.map((f) => show(f.path).length));
  const statusWidth = Math.max(0, ...result.findings.map((f) => f.status.length));
  for (const section of Object.keys(TITLES) as Section[]) {
    const rows = result.findings.filter((f) => f.section === section);
    if (rows.length === 0) continue;
    out.push(paint('1', TITLES[section]));
    for (const f of rows) {
      const line = `${MARKS[f.kind]} ${show(f.path).padEnd(pathWidth)}  ${f.status.padEnd(statusWidth)}  ${f.detail ?? ''}`;
      out.push(`  ${paint(COLOURS[f.kind], line.trimEnd())}`);
    }
    out.push('');
  }
  out.push(summary(result.findings, opts));
  return `${out.join('\n')}\n`;
}

export function renderJson(result: Result): string {
  const kinds: Kind[] = ['ok', 'gap', 'conflict', 'note', 'error'];
  return `${JSON.stringify(
    {
      findings: result.findings.map(({ section, kind, path, status, detail }) => ({ section, kind, path, status, detail })),
      actions: result.done.map((d) => {
        const { type, ...rest } = d.action;
        return { type, ...('content' in rest ? { path: rest.path, summary: rest.summary } : rest) };
      }),
      summary: Object.fromEntries(kinds.map((k) => [k, count(result.findings, k)])),
      exitCode: result.exitCode,
    },
    null,
    2,
  )}\n`;
}
