// Regression tests for bugs found in review. Most are "the only copy was deleted" cases.
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseJsonc } from 'jsonc-parser';
import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { at, check, fix, isLink, kindAt, read, repo, snapshot } from './helpers.js';

const unchangedByFix = (root: string, extra = {}) => {
  const before = snapshot(root);
  const r = fix(root, extra);
  expect(snapshot(root)).toEqual(before);
  expect(r.done).toEqual([]);
  return r;
};

describe('links that already point the other way', () => {
  it('.agents/skills -> .claude/skills: already shared, nothing deleted', () => {
    const root = repo({ '.claude/skills/foo/SKILL.md': 'x', '.agents/skills': { link: '../.claude/skills' } });
    const r = unchangedByFix(root);
    expect(at(r, '.claude/skills')[0]).toMatchObject({ kind: 'ok', status: 'shared' });
    expect(r.exitCode).toBe(0);
  });

  it('.agents -> .claude: already shared, nothing deleted', () => {
    const root = repo({ '.claude/skills/foo/SKILL.md': 'x', '.agents': { link: '.claude' } });
    expect(unchangedByFix(root).exitCode).toBe(0);
  });

  it('.claude -> .agents: already shared, nothing deleted', () => {
    const root = repo({ '.agents/skills/foo/SKILL.md': 'x', '.claude': { link: '.agents' } });
    expect(unchangedByFix(root).exitCode).toBe(0);
  });

  it('.agents/skills -> .github/skills: Copilot folder is shared; Claude gets a link', () => {
    const root = repo({ '.github/skills/foo/SKILL.md': 'x', '.agents/skills': { link: '../.github/skills' } });
    const r = fix(root);
    expect(kindAt(r, '.github/skills')).toEqual(['ok']);
    expect(read(root, '.github/skills/foo/SKILL.md')).toBe('x');
    expect(read(root, '.claude/skills/foo/SKILL.md')).toBe('x');
    expect(r.exitCode).toBe(0);
  });

  it('a canonical skill that is a link into .claude/skills: conflict, nothing deleted', () => {
    const root = repo({ '.claude/skills/foo/SKILL.md': 'x', '.agents/skills/foo': { link: '../../.claude/skills/foo' } });
    const r = unchangedByFix(root);
    expect(kindAt(r, '.claude/skills')).toEqual(['conflict']);
    expect(r.exitCode).toBe(2);
  });

  it('AGENTS.md -> CLAUDE.md: already shared, the real file survives', () => {
    const root = repo({ 'CLAUDE.md': 'rules', 'AGENTS.md': { link: 'CLAUDE.md' } });
    const r = unchangedByFix(root);
    expect(at(r, 'CLAUDE.md')[0]).toMatchObject({ kind: 'ok', status: 'shared' });
    expect(read(root, 'CLAUDE.md')).toBe('rules');
  });

  it('AGENTS.md -> GEMINI.md: already shared', () => {
    const root = repo({ 'GEMINI.md': 'rules', 'AGENTS.md': { link: 'GEMINI.md' } });
    const r = unchangedByFix(root);
    expect(at(r, 'GEMINI.md')[0]).toMatchObject({ kind: 'ok', status: 'shared' });
  });
});

describe('working links to somewhere else are not "broken"', () => {
  it('.claude/skills -> shared/skills with different canonical skills: conflict, left alone', () => {
    const root = repo({ 'shared/skills/a/SKILL.md': 'a', '.agents/skills/b/SKILL.md': 'b', '.claude/skills': { link: '../shared/skills' } });
    const r = unchangedByFix(root);
    expect(at(r, '.claude/skills')[0]).toMatchObject({ kind: 'conflict' });
    expect(r.exitCode).toBe(2);
  });

  it('CLAUDE.md -> docs/CLAUDE.md with a different AGENTS.md: conflict, left alone', () => {
    const root = repo({ 'docs/CLAUDE.md': 'claude', 'AGENTS.md': 'agents', 'CLAUDE.md': { link: 'docs/CLAUDE.md' } });
    expect(unchangedByFix(root).exitCode).toBe(2);
  });
});

describe('a failed link never leaves an agent worse off', () => {
  const failing = { symlink: () => { throw new Error('EPERM'); } };

  it('skills moved for a link that then fails are put back', () => {
    const root = repo({ '.claude/skills/a/SKILL.md': 'a', '.codex/': '' });
    const before = snapshot(root);
    const r = fix(root, { platform: 'win32', ...failing });
    expect(snapshot(root)).toEqual(before);
    expect(r.done).toEqual([]);
    expect(r.findings.find((f) => f.status === 'fix failed')!.detail).toContain('put back');
    expect(r.exitCode).toBe(2);
  });

  it('GEMINI.md renamed for a link that then fails is put back', () => {
    const root = repo({ 'GEMINI.md': 'rules', '.codex/': '' });
    const before = snapshot(root);
    expect(fix(root, failing).exitCode).toBe(2);
    expect(snapshot(root)).toEqual(before);
  });
});

describe('identical means identical', () => {
  it('same bytes but a different executable bit is a conflict, not a duplicate', () => {
    const root = repo({ '.agents/skills/a/run.sh': 'echo', '.claude/skills/a/run.sh': 'echo' });
    fs.chmodSync(path.join(root, '.claude/skills/a/run.sh'), 0o755);
    fs.chmodSync(path.join(root, '.agents/skills/a/run.sh'), 0o644);
    expect(unchangedByFix(root).exitCode).toBe(2);
  });
});

describe('config file encodings', () => {
  it('Cursor: a server that changes from stdio to http loses its stale type', () => {
    const root = repo({
      '.mcp.json': '{"mcpServers":{"foo":{"type":"http","url":"https://foo"}}}',
      '.cursor/mcp.json': '{"mcpServers":{"foo":{"type":"stdio","command":"old","args":["x"]}}}',
    });
    fix(root);
    expect(JSON.parse(read(root, '.cursor/mcp.json')).mcpServers.foo).toEqual({ url: 'https://foo' });
  });

  it('a byte-order mark in .mcp.json or a target is accepted and kept', () => {
    const root = repo({
      '.mcp.json': '﻿{"mcpServers":{"a":{"command":"x"}}}',
      '.cursor/mcp.json': '﻿{\n  "mcpServers": {}\n}\n',
    });
    expect(fix(root).exitCode).toBe(0);
    const text = read(root, '.cursor/mcp.json');
    expect(text.startsWith('﻿{')).toBe(true);
    expect(parseJsonc(text.slice(1)).mcpServers.a.command).toBe('x');
  });

  it('tab-indented JSON stays tab-indented', () => {
    const root = repo({ '.mcp.json': '{"mcpServers":{"a":{"command":"x"}}}', '.cursor/mcp.json': '{\n\t"mcpServers": {\n\t\t"b": { "command": "y" }\n\t}\n}\n' });
    fix(root);
    expect(read(root, '.cursor/mcp.json')).not.toMatch(/^ +"/m);
  });

  it('CRLF config.toml: neighbours keep their comments and line endings stay CRLF', () => {
    const toml = ['model = "x"', '', '[mcp_servers.foo] # mine', 'command = "old"', '', '# about other', '[mcp_servers.other]', 'command = "o"', ''].join('\r\n');
    const root = repo({ '.mcp.json': '{"mcpServers":{"foo":{"command":"new"}}}', '.codex/config.toml': toml });
    expect(fix(root).exitCode).toBe(0);
    const text = read(root, '.codex/config.toml');
    expect(text).toContain('# about other\r\n[mcp_servers.other]');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
    expect((parseToml(text) as any).mcp_servers.foo.command).toBe('new');
  });
});

describe('sanity', () => {
  it('a real folder merge still works after the alias guards', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': 'a', '.claude/skills/a/SKILL.md': 'a', '.claude/skills/b/SKILL.md': 'b' });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(read(root, '.agents/skills/b/SKILL.md')).toBe('b');
    expect(check(root).exitCode).toBe(0);
  });
});
