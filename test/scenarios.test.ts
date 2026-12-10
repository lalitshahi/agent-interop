import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { at, check, exists, fix, isLink, kindAt, read, repo } from './helpers.js';

const SKILL = '---\nname: a\ndescription: a\n---\n';
const MCP = JSON.stringify({ mcpServers: { fs: { command: 'npx', env: { TOKEN: '${TOKEN}' } } } });

describe('found by running real-world scenarios', () => {
  it("Gemini's own skills folder is merged into .agents/skills, with no link left behind", () => {
    const root = repo({ '.gemini/skills/a/SKILL.md': SKILL, '.claude/': '' });
    expect(at(check(root), '.gemini/skills')[0]).toMatchObject({ kind: 'gap', detail: 'only Gemini CLI sees them' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, '.agents/skills/a/SKILL.md')).toBe(SKILL);
    expect(exists(root, '.gemini/skills')).toBe(false);
    expect(isLink(root, '.claude/skills')).toBe(true);
  });

  it("Cursor's own skills folder merges into an existing .agents/skills", () => {
    const root = repo({ '.cursor/skills/c/SKILL.md': SKILL, '.agents/skills/a/SKILL.md': SKILL });
    expect(kindAt(check(root), '.cursor/skills')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(exists(root, '.agents/skills/c/SKILL.md')).toBe(true);
    expect(exists(root, '.cursor/skills')).toBe(false);
  });

  it('a clash in a native skills folder is a conflict and nothing moves', () => {
    const root = repo({ '.gemini/skills/a/SKILL.md': 'one', '.agents/skills/a/SKILL.md': 'two' });
    expect(fix(root).exitCode).toBe(2);
    expect(read(root, '.gemini/skills/a/SKILL.md')).toBe('one');
  });

  it('skills only Claude Code uses, with no other agent in sight: a note', () => {
    const root = repo({ '.claude/skills/a/SKILL.md': SKILL });
    expect(kindAt(check(root), '.claude/skills')).toEqual(['note']);
    expect(fix(root).done).toEqual([]);
    expect(kindAt(check(root, { all: true }), '.claude/skills')).toEqual(['gap']);
  });

  it('an empty skills folder is not worth reporting', () => {
    expect(check(repo({ '.claude/skills/': '', '.cursor/': '' })).findings).toEqual([]);
  });

  it('.DS_Store never causes a conflict and is not carried over', () => {
    const root = repo({
      '.claude/skills/a/SKILL.md': SKILL,
      '.claude/skills/a/.DS_Store': 'x',
      '.claude/skills/.DS_Store': 'x',
      '.agents/skills/a/SKILL.md': SKILL,
      '.agents/skills/.DS_Store': 'y',
    });
    expect(kindAt(check(root), '.claude/skills')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
  });

  it('skills linked one by one are accepted as linked', () => {
    const root = repo({
      '.agents/skills/a/SKILL.md': SKILL,
      '.agents/skills/b/SKILL.md': SKILL,
      '.claude/skills/a': { link: '../../.agents/skills/a' },
      '.claude/skills/b': { link: '../../.agents/skills/b' },
    });
    const r = check(root);
    expect(at(r, '.claude/skills')[0]).toMatchObject({ kind: 'ok', status: 'linked' });
    expect(r.exitCode).toBe(0);
  });

  it('skills linked one by one: missing and unlinked skills get their own links', () => {
    const root = repo({
      '.agents/skills/a/SKILL.md': SKILL,
      '.agents/skills/b/SKILL.md': SKILL,
      '.claude/skills/a': { link: '../../.agents/skills/a' },
      '.claude/skills/mine/SKILL.md': 'mine',
    });
    expect(kindAt(check(root), '.claude/skills')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(false);
    expect(isLink(root, '.claude/skills/b')).toBe(true);
    expect(isLink(root, '.claude/skills/mine')).toBe(true);
    expect(read(root, '.agents/skills/mine/SKILL.md')).toBe('mine');
    expect(read(root, '.claude/skills/mine/SKILL.md')).toBe('mine');
  });

  it('.agents being a file is reported before anything is tried', () => {
    const root = repo({ '.agents': 'oops', '.claude/skills/a/SKILL.md': SKILL, '.cursor/': '' });
    expect(at(check(root), '.claude/skills')[0]).toMatchObject({ kind: 'error', status: 'blocked' });
  });

  it('a mention of @AGENTS.md inside a sentence counts as an import', () => {
    const root = repo({ 'AGENTS.md': '# r', 'CLAUDE.md': 'See @AGENTS.md for the rules.\n' });
    expect(check(root).exitCode).toBe(0);
  });

  it('@AGENTS.md inside a code block or inline code is not an import', () => {
    for (const body of ['```\n@AGENTS.md\n```\n', 'write `@AGENTS.md` to import\n', 'mail me@AGENTS.md\n']) {
      expect(kindAt(check(repo({ 'AGENTS.md': '# r', 'CLAUDE.md': body })), 'CLAUDE.md')).toEqual(['conflict']);
    }
  });

  it('only .claude/CLAUDE.md with another agent in use: moved to AGENTS.md and linked', () => {
    const root = repo({ '.claude/CLAUDE.md': '# rules', '.cursor/': '' });
    expect(kindAt(check(root), '.claude/CLAUDE.md')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, 'AGENTS.md')).toBe('# rules');
    expect(fs.readlinkSync(path.join(root, '.claude/CLAUDE.md'))).toBe(path.join('..', 'AGENTS.md'));
    expect(read(root, '.claude/CLAUDE.md')).toBe('# rules');
  });

  it('an empty CLAUDE.md beside a real AGENTS.md is replaced by a link', () => {
    const root = repo({ 'CLAUDE.md': '\n', 'AGENTS.md': '# rules' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, 'CLAUDE.md')).toBe('# rules');
  });

  it('an empty AGENTS.md beside a real CLAUDE.md takes the real content', () => {
    const root = repo({ 'CLAUDE.md': '# rules', 'AGENTS.md': '' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, 'AGENTS.md')).toBe('# rules');
    expect(isLink(root, 'CLAUDE.md')).toBe(true);
  });

  it('a package inside a repository counts agents used at the top of the repository', () => {
    const root = repo({ '.git/': '', '.cursor/': '', 'packages/api/CLAUDE.md': '# api' });
    const pkg = path.join(root, 'packages/api');
    expect(kindAt(check(pkg), 'CLAUDE.md')).toEqual(['gap']);
    const alone = repo({ '.git/': '', '.claude/': '', 'packages/api/CLAUDE.md': '# api' });
    expect(kindAt(check(path.join(alone, 'packages/api')), 'CLAUDE.md')).toEqual(['note']);
  });

  it('never writes through a linked config file, least of all into .mcp.json', () => {
    const root = repo({ '.mcp.json': MCP, '.cursor/mcp.json': { link: '../.mcp.json' }, '.codex/config.toml': { link: '../shared.toml' }, 'shared.toml': '' });
    const r = fix(root);
    expect(read(root, '.mcp.json')).toBe(MCP);
    expect(read(root, 'shared.toml')).toBe('');
    expect(kindAt(r, '.cursor/mcp.json')).toEqual(['note']);
    expect(kindAt(r, '.codex/config.toml')).toEqual(['note']);
  });

  it('says which server settings are not copied', () => {
    const root = repo({ '.mcp.json': JSON.stringify({ mcpServers: { a: { command: 'x', cwd: './t', timeout: 5 } } }), '.cursor/': '' });
    expect(at(check(root), '.mcp.json').map((f) => f.detail)).toContain('a: cwd, timeout stay in .mcp.json only');
  });
});

describe('fix order', () => {
  it('skills found only in a later agent folder still get linked for Claude Code', () => {
    const root = repo({ '.github/skills/a/SKILL.md': SKILL, '.claude/': '' });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(isLink(root, '.github/skills')).toBe(true);
  });
});
