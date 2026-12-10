# agent-interop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A zero-config CLI that reports which coding agents can see a repo's skills, instruction files and MCP servers, and closes the gaps with `--fix`.

**Architecture:** Each unit (one skills folder, one instruction file, one MCP target) has a pure `scan` that reads the disk and returns `Finding`s carrying the `Action`s that would fix them. `--fix` runs units in order, executing each unit's actions straight after scanning it, then rescans for the exit code. `--dry-run` prints actions without executing.

**Tech Stack:** Node 20+, TypeScript (ESM, `tsc` to `dist/`), vitest, `jsonc-parser`, `smol-toml`.

**Spec:** `docs/superpowers/specs/2026-12-09-agent-interop-design.md` (the confirmed matrix and "Consequences" list override the first table).

## Global Constraints

- Node 20+, MIT, package name `agent-interop`, bin `agent-interop`.
- Runtime deps: `jsonc-parser`, `smol-toml` only.
- Never overwrite or delete skills or instruction content that differs; MCP: `.mcp.json` wins.
- Every fix is idempotent.
- Exit codes: 0 none, 1 gaps, 2 conflicts or errors.

## Review Focus

1. A skills folder containing stray files (not skill folders): they move with the folder; nothing is lost.
2. A dangling symlink at `.claude/skills` or `CLAUDE.md`: reported as a broken link and replaced, not a crash.
3. `.mcp.json` or a target file with comments, trailing commas, or invalid syntax: comments survive an edit; invalid files are reported, exit 2, untouched.
4. A Codex `config.toml` with other settings and comments: everything outside the edited `[mcp_servers.<name>]` tables is byte-identical after fix.
5. Running in a folder with nothing agent-related: prints a one-line "nothing found" and exits 0.

## Files

- `src/types.ts`: `Finding`, `Action`, `Ctx`.
- `src/fsutil.ts`: link detection and creation, tree comparison.
- `src/skills.ts`, `src/instructions.ts`: scans for the link-based units.
- `src/mcp/source.ts`: read and normalise `.mcp.json`.
- `src/mcp/json-target.ts`: Cursor and Gemini (JSONC edit in place).
- `src/mcp/codex.ts`: Codex TOML.
- `src/mcp/index.ts`: MCP scan, VS Code and global notes.
- `src/run.ts`: unit ordering, fix loop, action execution.
- `src/report.ts`: text and JSON rendering.
- `src/cli.ts`: argument parsing, entry point.
- `test/*.test.ts`: one file per source module, temp-folder based.

## Interfaces

```ts
type Kind = 'ok' | 'gap' | 'conflict' | 'note' | 'error';
type Section = 'skills' | 'instructions' | 'mcp';
type Action =
  | { type: 'link'; path: string; target: string; dir: boolean; fallback?: string }
  | { type: 'move'; from: string; to: string }
  | { type: 'remove'; path: string }          // identical duplicate or broken link only
  | { type: 'write'; path: string; content: string; summary: string };
interface Finding { section: Section; kind: Kind; path: string; status: string; detail?: string; actions: Action[] }
interface Ctx { root: string; home: string; global: boolean; all: boolean; platform: NodeJS.Platform;
                symlink?: typeof import('node:fs').symlinkSync }
type Unit = { id: string; scan(ctx: Ctx): Finding[] };
function units(ctx: Ctx): Unit[];
function run(ctx: Ctx, opts: { fix: boolean; dryRun: boolean }): { findings: Finding[]; done: Action[]; exitCode: 0 | 1 | 2 };
```

Paths in findings and actions are relative to `ctx.root` (or `~/...` for global) for display; execution resolves them.

## Tasks

### Task 1: Scaffold, types, fsutil
- [ ] `package.json`, `tsconfig.json`, `vitest`, `.gitignore`, `LICENSE`.
- [ ] Tests then code for `linkState(path, target): 'missing' | 'linked' | 'broken' | 'real'` (broken = dangling symlink, symlink elsewhere, or a text stub whose content is the link target), `makeLink(action, ctx)` (relative symlink; junction with absolute target on win32 for dirs; `fallback` content written when a file symlink throws), `sameTree(a, b)`.
- [ ] Commit.

### Task 2: Skills unit
- [ ] Tests for every skills row of the spec's state table, plus stray files, broken link, Copilot marker gating, `--all`, `--global` (home paths).
- [ ] `skillsUnits(ctx): Unit[]`.
- [ ] Commit.

### Task 3: Instructions unit
- [ ] Tests: AGENTS.md only (Claude ok; Gemini gap when marked; ok when `context.fileName` lists it), CLAUDE.md only (rename + link), linked, import line counts as linked, identical, different (conflict), `.claude/CLAUDE.md` cases, Windows fallback via injected failing `symlink`.
- [ ] `instructionUnits(ctx): Unit[]`.
- [ ] Commit.

### Task 4: MCP source and JSON targets
- [ ] Tests: normalisation; Cursor `${VAR}` to `${env:VAR}`, default-form skipped with note; Gemini `httpUrl`/`url`; missing file created; differing server rewritten with unmanaged keys and comments preserved; target-only note; invalid JSON error; folder gating.
- [ ] `readSource`, `jsonTargetUnit(spec)`.
- [ ] Commit.

### Task 5: Codex target, VS Code and global notes
- [ ] Tests: stdio and http rendering; the three env patterns; other refs skipped; sse skipped; edit preserves bytes outside the server's tables; unmanaged keys kept; inline-table definition is an error; invalid TOML error.
- [ ] `codexUnit`, `mcpNotes`.
- [ ] Commit.

### Task 6: run, report, cli
- [ ] Tests: fix then rescan is clean; second fix does nothing; dry-run changes nothing; exit codes for gap, conflict, note-only; JSON shape; empty folder message; text output matches the spec's layout.
- [ ] `run`, `renderText`, `renderJson`, `cli`.
- [ ] README. Commit.

### Task 7: End-to-end
- [ ] Build, then run the built binary against a sample repo: check, dry-run, fix, check again.
