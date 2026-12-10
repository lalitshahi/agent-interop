import { describe, expect, it } from 'vitest';
import { at, check, fix, isLink, kindAt, read, repo, snapshot } from './helpers.js';

describe('instructions', () => {
  it('AGENTS.md alone is fine for Claude Code', () => {
    const r = check(repo({ 'AGENTS.md': 'rules' }));
    expect(kindAt(r, 'AGENTS.md')).toEqual(['ok']);
    expect(at(r, 'CLAUDE.md')[0]).toMatchObject({ kind: 'ok', status: 'not needed' });
    expect(r.exitCode).toBe(0);
  });

  it('CLAUDE.md alone, no other agent in use: a note, exit 0, fix leaves it', () => {
    const root = repo({ 'CLAUDE.md': 'rules', '.claude/settings.json': '{}' });
    const before = snapshot(root);
    const r = fix(root);
    expect(at(r, 'CLAUDE.md')[0]).toMatchObject({ kind: 'note', status: 'found' });
    expect(r.exitCode).toBe(0);
    expect(snapshot(root)).toEqual(before);
    expect(kindAt(check(root, { all: true }), 'CLAUDE.md')).toEqual(['gap']);
  });

  it('CLAUDE.md alone, another agent in use: fix renames it to AGENTS.md and links back', () => {
    const root = repo({ 'CLAUDE.md': 'rules', '.cursor/': '' });
    expect(at(check(root), 'CLAUDE.md')[0]).toMatchObject({ kind: 'gap', detail: 'only Claude Code reads it' });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, 'CLAUDE.md')).toBe(true);
    expect(isLink(root, 'AGENTS.md')).toBe(false);
    expect(read(root, 'AGENTS.md')).toBe('rules');
    expect(read(root, 'CLAUDE.md')).toBe('rules');
  });

  it('a CLAUDE.md that imports AGENTS.md counts as linked, whatever else it holds', () => {
    const root = repo({ 'AGENTS.md': 'rules', 'CLAUDE.md': '@AGENTS.md\n\nClaude-only notes\n' });
    const r = check(root);
    expect(at(r, 'CLAUDE.md')[0]).toMatchObject({ kind: 'ok', status: 'imports AGENTS.md' });
    expect(r.exitCode).toBe(0);
  });

  it('identical copies: fix replaces CLAUDE.md with a link', () => {
    const root = repo({ 'AGENTS.md': 'rules', 'CLAUDE.md': 'rules' });
    expect(kindAt(check(root), 'CLAUDE.md')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, 'CLAUDE.md')).toBe(true);
  });

  it('different contents: conflict, nothing touched', () => {
    const root = repo({ 'AGENTS.md': 'rules', 'CLAUDE.md': 'other rules' });
    const before = snapshot(root);
    const r = fix(root);
    expect(kindAt(r, 'CLAUDE.md')).toEqual(['conflict']);
    expect(at(r, 'CLAUDE.md')[0]!.detail).toContain('@AGENTS.md');
    expect(r.exitCode).toBe(2);
    expect(snapshot(root)).toEqual(before);
  });

  it('dangling CLAUDE.md symlink is replaced', () => {
    const root = repo({ 'AGENTS.md': 'rules', 'CLAUDE.md': { link: 'GONE.md' } });
    expect(at(check(root), 'CLAUDE.md')[0]).toMatchObject({ kind: 'gap', status: 'broken link' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, 'CLAUDE.md')).toBe('rules');
  });

  it('when a file symlink cannot be created, CLAUDE.md is written with an import', () => {
    const root = repo({ 'CLAUDE.md': 'rules', '.cursor/': '' });
    const r = fix(root, {
      platform: 'win32',
      symlink: () => {
        throw new Error('EPERM');
      },
    });
    expect(read(root, 'CLAUDE.md')).toBe('@AGENTS.md\n');
    expect(read(root, 'AGENTS.md')).toBe('rules');
    expect(r.done.map((d) => d.text).join('\n')).toContain('imports AGENTS.md');
    expect(r.exitCode).toBe(0);
  });

  it('.claude/CLAUDE.md without an import hides AGENTS.md from Claude Code', () => {
    const hidden = check(repo({ 'AGENTS.md': 'rules', '.claude/CLAUDE.md': 'claude rules' }));
    expect(at(hidden, '.claude/CLAUDE.md')[0]).toMatchObject({ kind: 'conflict' });
    const imported = check(repo({ 'AGENTS.md': 'rules', '.claude/CLAUDE.md': '@../AGENTS.md\n' }));
    expect(kindAt(imported, '.claude/CLAUDE.md')).toEqual(['ok']);
  });

  it('Gemini CLI needs GEMINI.md, but only when the repo uses Gemini CLI', () => {
    expect(at(check(repo({ 'AGENTS.md': 'rules' })), 'GEMINI.md')).toEqual([]);

    const root = repo({ 'AGENTS.md': 'rules', '.gemini/': '' });
    expect(at(check(root), 'GEMINI.md')[0]).toMatchObject({ kind: 'gap', detail: 'Gemini CLI sees no instructions' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, 'GEMINI.md')).toBe('rules');
  });

  it('Gemini CLI is fine when context.fileName lists AGENTS.md', () => {
    const settings = '{\n  // comment\n  "context": { "fileName": ["AGENTS.md", "GEMINI.md"] },\n}\n';
    const r = check(repo({ 'AGENTS.md': 'rules', '.gemini/settings.json': settings }));
    expect(at(r, '.gemini/settings.json')[0]).toMatchObject({ kind: 'ok', status: 'lists AGENTS.md' });
    expect(at(r, 'GEMINI.md')).toEqual([]);
  });

  it('GEMINI.md has no fallback: a failed link is reported, not hidden', () => {
    const root = repo({ 'AGENTS.md': 'rules', '.gemini/': '' });
    const r = fix(root, {
      symlink: () => {
        throw new Error('EPERM: operation not permitted');
      },
    });
    expect(r.exitCode).toBe(2);
    expect(r.findings.some((f) => f.kind === 'error' && f.status === 'fix failed')).toBe(true);
  });
});
