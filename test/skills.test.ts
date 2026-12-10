import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { at, check, exists, fix, isLink, kindAt, read, repo, snapshot } from './helpers.js';

const SKILL = '---\nname: a\n---\nbody\n';

describe('skills', () => {
  it('reports nothing when no skills exist anywhere', () => {
    const r = check(repo());
    expect(r.findings).toEqual([]);
    expect(r.exitCode).toBe(0);
  });

  it('only canonical: gap, fix links .claude/skills', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.agents/skills/b/SKILL.md': SKILL });
    const r = check(root);
    expect(kindAt(r, '.agents/skills')).toEqual(['ok']);
    expect(at(r, '.agents/skills')[0]!.status).toBe('2 skills');
    expect(at(r, '.claude/skills')[0]).toMatchObject({ kind: 'gap', status: 'missing', detail: 'Claude Code sees 0 of 2 skills' });
    expect(r.exitCode).toBe(1);

    const fixed = fix(root);
    expect(fixed.exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(fs.readlinkSync(path.join(root, '.claude/skills'))).toBe(path.join('..', '.agents', 'skills'));
    expect(read(root, '.claude/skills/a/SKILL.md')).toBe(SKILL);
  });

  it('only .claude/skills: fix moves it to canonical and links back, stray files included', () => {
    const root = repo({ '.claude/skills/a/SKILL.md': SKILL, '.claude/skills/README.md': 'notes', '.codex/': '' });
    expect(at(check(root), '.claude/skills')[0]).toMatchObject({ kind: 'gap', detail: 'only Claude Code sees them' });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(isLink(root, '.agents/skills')).toBe(false);
    expect(read(root, '.agents/skills/a/SKILL.md')).toBe(SKILL);
    expect(read(root, '.agents/skills/README.md')).toBe('notes');
  });

  it('already linked: ok, and fix changes nothing', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.claude/skills': { link: '../.agents/skills' } });
    expect(check(root).exitCode).toBe(0);
    const before = snapshot(root);
    expect(fix(root).done).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  it('both real and disjoint: fix merges into canonical', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.claude/skills/b/SKILL.md': 'other' });
    expect(kindAt(check(root), '.claude/skills')).toEqual(['gap']);
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, '.agents/skills/b/SKILL.md')).toBe('other');
    expect(isLink(root, '.claude/skills')).toBe(true);
  });

  it('both real, same name and content: keeps the canonical copy', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.claude/skills/a/SKILL.md': SKILL });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(read(root, '.agents/skills/a/SKILL.md')).toBe(SKILL);
  });

  it('both real, same name, different content: conflict, nothing touched', () => {
    const root = repo({
      '.agents/skills/a/SKILL.md': SKILL,
      '.claude/skills/a/SKILL.md': 'different',
      '.claude/skills/b/SKILL.md': 'b',
    });
    const before = snapshot(root);
    const r = fix(root);
    expect(at(r, '.claude/skills')[0]).toMatchObject({ kind: 'conflict', detail: 'differs from .agents/skills: a' });
    expect(r.exitCode).toBe(2);
    expect(r.done).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  it('dangling symlink is a broken link, replaced by fix', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.claude/skills': { link: '../nowhere' } });
    expect(at(check(root), '.claude/skills')[0]).toMatchObject({ kind: 'gap', status: 'broken link' });
    expect(fix(root).exitCode).toBe(0);
    expect(read(root, '.claude/skills/a/SKILL.md')).toBe(SKILL);
  });

  it('git text stub left on Windows checkouts is a broken link', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL, '.claude/skills': '../.agents/skills' });
    expect(at(check(root), '.claude/skills')[0]).toMatchObject({ kind: 'gap', status: 'broken link' });
    expect(fix(root).exitCode).toBe(0);
    expect(isLink(root, '.claude/skills')).toBe(true);
  });

  it('Copilot folder is only considered when the repo uses Copilot, or with --all', () => {
    const plain = repo({ '.agents/skills/a/SKILL.md': SKILL });
    expect(at(check(plain), '.github/skills')).toEqual([]);
    expect(kindAt(check(plain, { all: true }), '.github/skills')).toEqual(['gap']);

    const uses = repo({ '.agents/skills/a/SKILL.md': SKILL, '.vscode/': '' });
    expect(kindAt(check(uses), '.github/skills')).toEqual(['gap']);
    expect(fix(uses).exitCode).toBe(0);
    expect(read(uses, '.github/skills/a/SKILL.md')).toBe(SKILL);
  });

  it('two agent folders and no canonical: both end up merged and linked', () => {
    const root = repo({ '.claude/skills/a/SKILL.md': SKILL, '.github/skills/b/SKILL.md': 'b' });
    expect(fix(root).exitCode).toBe(0);
    expect(exists(root, '.agents/skills/a/SKILL.md')).toBe(true);
    expect(exists(root, '.agents/skills/b/SKILL.md')).toBe(true);
    expect(isLink(root, '.claude/skills')).toBe(true);
    expect(isLink(root, '.github/skills')).toBe(true);
  });

  it('on Windows, folders are linked with an absolute junction', () => {
    const root = repo({ '.agents/skills/a/SKILL.md': SKILL });
    const calls: unknown[][] = [];
    fix(root, { platform: 'win32', symlink: (...args) => void calls.push(args) });
    expect(calls).toEqual([[path.join(root, '.agents', 'skills'), path.join(root, '.claude', 'skills'), 'junction']]);
  });

  it('--global works on the home folder and never looks at instruction files', () => {
    const home = repo({ '.agents/skills/a/SKILL.md': SKILL, 'AGENTS.md': 'x', '.copilot/': '' });
    const r = check(home, { global: true });
    expect(kindAt(r, '.claude/skills')).toEqual(['gap']);
    expect(kindAt(r, '.copilot/skills')).toEqual(['gap']);
    expect(r.findings.some((f) => f.section === 'instructions')).toBe(false);
    expect(fix(home, { global: true }).exitCode).toBe(0);
    expect(isLink(home, '.claude/skills')).toBe(true);
  });

  it('fix is idempotent', () => {
    const root = repo({ '.claude/skills/a/SKILL.md': SKILL, '.agents/skills/b/SKILL.md': 'b' });
    fix(root);
    const before = snapshot(root);
    const again = fix(root);
    expect(again.done).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });
});
