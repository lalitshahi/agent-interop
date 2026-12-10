import { describe, expect, it } from 'vitest';
import { main, type Io } from '../src/cli.js';
import { repo, snapshot } from './helpers.js';

function cli(args: string[], cwd: string, home = repo()) {
  let out = '';
  let err = '';
  const io: Io = { cwd, home, platform: 'darwin', colour: false, out: (t) => (out += t), err: (t) => (err += t) };
  return { code: main(args, io), out, err };
}

const FILES = {
  '.agents/skills/a/SKILL.md': 'a',
  '.agents/skills/b/SKILL.md': 'b',
  'AGENTS.md': 'rules',
  '.mcp.json': '{"mcpServers":{"x":{"command":"npx"}}}',
  '.cursor/': '',
};

describe('cli', () => {
  it('empty folder: one line, exit 0', () => {
    const r = cli([], repo());
    expect(r.out).toBe('Nothing agent-related found in this folder.\n');
    expect(r.code).toBe(0);
  });

  it('check prints the report and exits 1 when there are gaps', () => {
    const r = cli([], repo(FILES));
    expect(r.code).toBe(1);
    expect(r.out).toBe(
      [
        'Skills',
        '  ✓ .agents/skills    2 skills    Codex, Cursor, Gemini CLI',
        '  ✗ .claude/skills    missing     Claude Code sees 0 of 2 skills',
        '',
        'Instructions',
        '  ✓ AGENTS.md         found       Codex, Cursor, VS Code Copilot',
        '  ✓ CLAUDE.md         not needed  Claude Code 2.1.277+ reads AGENTS.md itself',
        '',
        'MCP servers',
        '  ✓ .mcp.json         1 server    Claude Code',
        '  ✗ .cursor/mcp.json  missing     Cursor sees 0 of 1',
        '',
        '2 gaps. Run with --fix to close the gaps.',
        '',
      ].join('\n'),
    );
  });

  it('--dry-run lists the changes and makes none', () => {
    const root = repo(FILES);
    const before = snapshot(root);
    const r = cli(['--dry-run'], root);
    expect(r.out).toContain('would link    .claude/skills -> .agents/skills');
    expect(r.out).toContain('would write   .cursor/mcp.json (x from .mcp.json)');
    expect(r.code).toBe(1);
    expect(snapshot(root)).toEqual(before);
  });

  it('--fix lists what it did, then a clean report, exit 0', () => {
    const root = repo(FILES);
    const r = cli(['--fix'], root);
    expect(r.out).toContain('linked   .claude/skills -> .agents/skills');
    expect(r.out).toContain('wrote    .cursor/mcp.json (x from .mcp.json)');
    expect(r.out).toContain('No gaps. Every agent here sees the same thing.');
    expect(r.code).toBe(0);
    expect(cli([], root).code).toBe(0);
  });

  it('conflicts exit 2 and say fix will not touch them', () => {
    const r = cli(['--fix'], repo({ 'AGENTS.md': 'a', 'CLAUDE.md': 'b' }));
    expect(r.code).toBe(2);
    expect(r.out).toContain('1 conflict. Conflicts need your decision; --fix leaves them alone.');
  });

  it('--json is machine-readable and omits file contents', () => {
    const r = cli(['--json', '--dry-run'], repo(FILES));
    const parsed = JSON.parse(r.out);
    expect(parsed.summary).toEqual({ ok: 4, gap: 2, conflict: 0, note: 0, error: 0 });
    expect(parsed.exitCode).toBe(1);
    expect(parsed.actions).toContainEqual({ type: 'link', path: '.claude/skills', target: '.agents/skills', dir: true });
    expect(parsed.actions.find((a: { type: string }) => a.type === 'write')).toEqual({ type: 'write', path: '.cursor/mcp.json', summary: 'x from .mcp.json' });
  });

  it('--global shows home paths with ~/', () => {
    const home = repo({ '.agents/skills/a/SKILL.md': 'a' });
    const r = cli(['--global'], repo(), home);
    expect(r.out).toContain('✗ ~/.claude/skills');
    expect(r.code).toBe(1);
  });

  it('unknown flags fail with usage help, exit 2', () => {
    const r = cli(['--nope'], repo());
    expect(r.code).toBe(2);
    expect(r.err).toContain('--help');
  });

  it('--help and --version', () => {
    expect(cli(['--help'], repo()).out).toContain('Usage: agent-interop');
    expect(cli(['--version'], repo()).out).toBe('0.1.0\n');
  });
});
