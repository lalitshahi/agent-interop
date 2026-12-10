# agent-interop: design

Date: 2026-12-09. Status: awaiting approval.

## Intent

An open-source CLI that shows, for one repo or for the home folder, which
coding agent can see which skills, instruction files and MCP servers, and
closes the gaps so there is one source of truth.

Why: coding agents each read their own dotfolder. Claude Code reads only
`.claude/skills` and `CLAUDE.md`; most others read `.agents/skills` and
`AGENTS.md`. The Interoperable Context letter (7 December 2026) made this
topical. The goal for the author is reach and credibility, not revenue: a
tool whose check output is worth screenshotting in a thread.

## Goals

- `npx agent-interop` prints a clear, read-only report of gaps.
- `--fix` closes every gap it reported, safely.
- Covers skills, instruction files and MCP servers.
- Works per repo (default) and for the home folder (`--global`).
- Works on macOS, Linux and Windows without admin rights.
- Usable in CI: exit code 1 when gaps exist, `--json` for machines.

## Non-goals

- Installing or downloading skills (other tools do this).
- Syncing chat history, memory or personal settings.
- Agent Plugins (the fourth spec in the letter): report-only at most, later.
- A config file. The tool is zero-config.

## Anti-goals

- Never overwrite or delete skills or instruction files. When two places
  hold different content for the same thing, report and stop. The one
  declared exception is MCP, where `.mcp.json` wins (see below).
- Never write to a file that holds an app's private state
  (`~/.claude.json`).
- No output that needs explaining. The report must read at a glance.

## Agents covered

Claude Code, Codex, Cursor, VS Code (Copilot), Gemini CLI. Held in one
table in the code so adding an agent is one entry.

| Agent | Skills | Instructions | MCP (project) |
|---|---|---|---|
| Claude Code | `.claude/skills` | `CLAUDE.md` | `.mcp.json`, key `mcpServers` |
| Codex | `.agents/skills` | `AGENTS.md` | `.codex/config.toml`, `[mcp_servers.*]` |
| Cursor | `.agents/skills` | `AGENTS.md` | `.cursor/mcp.json`, key `mcpServers` |
| VS Code | `.agents/skills` | `AGENTS.md` | `.vscode/mcp.json`, key `servers` |
| Gemini CLI | `.agents/skills` | `AGENTS.md` | `.gemini/settings.json`, key `mcpServers` |

**The table above is superseded.** Vendor docs were read on 2026-12-09
and the confirmed matrix is:

| Agent | Skills (project) | Instructions | MCP (project) |
|---|---|---|---|
| Claude Code | `.claude/skills` only | `CLAUDE.md`; reads `AGENTS.md` itself when no `CLAUDE.md` exists (v2.1.277+); `@AGENTS.md` import supported | `.mcp.json`, `mcpServers`, `${VAR}` / `${VAR:-default}` |
| Codex | `.agents/skills` | `AGENTS.md` | `.codex/config.toml` (trusted projects), `[mcp_servers.<name>]`, no interpolation; `env_vars`, `bearer_token_env_var`, `env_http_headers` |
| Cursor | `.agents/skills` (also `.cursor/skills`, `.claude/skills`) | `AGENTS.md` | `.cursor/mcp.json`, `mcpServers`, `${env:NAME}` |
| VS Code Copilot | `.github/skills` (whether it reads `.agents/skills` is not stated) | `AGENTS.md` | reads root `.mcp.json` behind an experimental setting; `.vscode/mcp.json` is legacy |
| Gemini CLI | `.agents/skills` (alias of `.gemini/skills`) | `GEMINI.md` by default; `AGENTS.md` only if `context.fileName` lists it | `.gemini/settings.json`, `mcpServers`, `${VAR}`; `httpUrl` for HTTP, `url` for SSE |

Cursor's docs now redirect to docs.grok.com and describe the product as
"Grok Build", still using `.cursor/` paths. The tool labels it "Cursor".

Consequences for behaviour:

- Skills: `.claude/skills` is always linked to canonical; `.github/skills`
  is linked when the repo uses Copilot (`.github/skills`,
  `.github/copilot-instructions.md` or `.vscode` exists) or with `--all`.
- Instructions: `AGENTS.md` alone is ok for Claude Code. `GEMINI.md` is
  linked to `AGENTS.md` when the repo uses Gemini CLI (`.gemini` or
  `GEMINI.md` exists) or with `--all`, unless `context.fileName` already
  lists `AGENTS.md`.
- MCP: written for Cursor, Codex and Gemini CLI. VS Code is a note only,
  because its current location is the same `.mcp.json` and the older file
  is documented as legacy.
- Codex has no interpolation, so only three patterns translate: an env
  entry `NAME: "${NAME}"`, a header `Authorization: "Bearer ${NAME}"`,
  and a header whose whole value is `${NAME}`. A server using any other
  reference is skipped for Codex with a note. For Cursor, `${NAME}`
  becomes `${env:NAME}` and `${NAME:-default}` cannot be expressed, so
  that server is skipped with a note.
- `--global` also links `~/.copilot/skills` when `~/.copilot` exists.

## Approaches considered

1. **Plain symlink tool.** Smallest, but `skills-link`, `agentlink`,
   `skillink` and `agentsync` already do it.
2. **Check first, fix on request (chosen).** A read-only report by
   default, `--fix` to act. The report is the differentiator; nobody found
   in the search ships the diagnostic. Chosen by the author, who then
   asked for MCP and home-folder support to be included rather than
   deferred.
3. **Full config translator** with its own neutral config file. Rejected:
   it adds a new file format, which is the problem the tool exists to
   reduce.

## Behaviour

### Skills and instructions (symlinks)

Canonical locations: `.agents/skills` and `AGENTS.md`. Claude Code's
locations become links to them.

| State | Check says | Fix does |
|---|---|---|
| Only canonical exists | gap | link Claude location to canonical |
| Only Claude location exists | gap | move it to canonical, link back |
| Both, already linked | ok | nothing |
| Both real, skills disjoint | gap | move Claude-only skills into canonical, link |
| Both real, same name, same content | gap | keep canonical copy, link |
| Both real, same name, different content | conflict | nothing; list the names; exit 2 |
| `AGENTS.md` and `CLAUDE.md` both real and different | conflict | nothing; exit 2 |
| Neither exists | nothing to report | nothing |

A real `CLAUDE.md` that contains an `@AGENTS.md` import line counts as
linked, whatever else it contains. That is a common hand-made setup and
is also the tool's own Windows fallback. For the "both real and
different" conflict, the message suggests adding that import line.

When only `CLAUDE.md` exists, fix renames it to `AGENTS.md` and links
back, and says so: its content becomes visible to every agent.

Links and sharing (assistant's call): on macOS and Linux, links are
relative symlinks and can be committed to git. On Windows, folder links
are junctions (absolute, local to that machine, not committable) and file
links fall back to a one-line `CLAUDE.md` containing `@AGENTS.md` when
symlink creation fails. A committed symlink that git checked out on
Windows as a small text stub is reported as a broken link, and fix
repairs it locally. The tool is safe to re-run after every clone. Windows
behaviour is unverified until it runs in Windows CI.

Scope is the folder the command runs in. Nested `AGENTS.md`, `CLAUDE.md`
or skills folders in a monorepo are not scanned in this version; the user
runs the tool in each package. (Assistant's call, to keep the report
readable.)

The model is "canonical location plus each agent's own locations", not
"canonical versus Claude". If vendor docs show an agent reads a different
default (for example its own instruction file name), that agent gets its
own row and link. If an agent, Claude Code included, turns out to read
the canonical path natively, check reports it as ok and nothing is
linked; the tool still ships.

### MCP servers (generated, not linked)

File formats differ, so links cannot work. Source of truth: `.mcp.json`.
Fix writes the same servers into each other agent's file, touching only
the servers key and leaving the rest of the file alone.

The tool keeps no state file, so it cannot tell "the source changed" from
"someone edited the target". The rule is therefore simple (assistant's
call): for any server named in `.mcp.json`, `.mcp.json` wins.

- Same name, same definition: ok.
- Same name, different definition: gap ("differs from .mcp.json"). Fix
  rewrites that server from the source and prints each server it changed.
  `--dry-run` previews it. There is no `--force`.
- A server in a target that is absent from the source: left alone, shown
  as a note. Consequence: deleting a server from `.mcp.json` does not
  remove it elsewhere; the note is how the user finds it.
- No `.mcp.json` but another agent has servers: note naming the file; fix
  does not pick a source for the user.
- Target files are edited in place, preserving comments, ordering and
  formatting (format-preserving JSONC edits; for TOML, only the
  `[mcp_servers.<name>]` tables are replaced or appended as text).
- A target file that does not parse is skipped with an error; exit 2.
- Env-var references are translated between syntaxes where they differ
  (confirm syntaxes against vendor docs).
- Servers a target cannot express (for example a transport it lacks) are
  skipped with a line saying so.
- Only agents the repo already uses get MCP files: a target file is
  written when its folder (`.cursor`, `.vscode`, `.codex`, `.gemini`)
  already exists, or when `--all` is passed. This is the author's
  assistant's call, to avoid littering repos with four new folders.

Check detects drift: after a fix, editing `.mcp.json` makes the next
check report the targets as stale.

### `--global`

Same skills logic for `~/.agents/skills` and `~/.claude/skills`. MCP in
the home folder is report-only: Claude Code keeps user-scope servers in
`~/.claude.json`, which also holds app state, and there is no neutral
source file. Home-level instruction files are out of scope: there is no
agreed home location for `AGENTS.md`.

### Output

```
$ npx agent-interop

Skills
  .agents/skills   3 skills   Codex, Cursor, VS Code, Gemini CLI
  .claude/skills   missing    Claude Code sees 0 skills

Instructions
  AGENTS.md        found      Codex, Cursor, VS Code, Gemini CLI
  CLAUDE.md        missing    Claude Code sees no instructions

MCP servers
  .mcp.json            2 servers   Claude Code
  .cursor/mcp.json     missing     Cursor sees 0 of 2

3 gaps. Run with --fix to close them.
```

Every finding is one of three kinds:

- **gap**: `--fix` can close it. Exit 1.
- **conflict**: needs the user to decide; fix will not touch it. Exit 2.
- **note**: worth knowing, nothing for fix to do (target-only server,
  server a target cannot express, no `.mcp.json`, home-folder MCP).
  Exit 0.

Flags: `--fix`, `--global`, `--all`, `--dry-run` (print what fix would
do), `--json`, `--help`, `--version`.
Exit codes: 0 no gaps, 1 gaps, 2 conflicts or errors.
Colour when the terminal supports it; plain when piped.

## Constraints

- Node 20+, TypeScript, published to npm as `agent-interop` (name free on
  2026-12-09), MIT licence.
- Runtime dependencies kept to a TOML parser and a format-preserving
  JSONC editor.
- Every fix is idempotent: running it twice changes nothing the second
  time.

## Testing

Unit tests against temporary folders for every row of the state table,
every MCP rule, idempotence, and dry-run changing nothing. Windows
behaviour is tested by injecting the link function, since the build
machine is a Mac; real Windows is unverified until CI runs there.

## Left to the builder

- Module layout, argument parsing, colour handling.
- How "same content" is compared for skills (byte comparison of files is
  enough).
- TOML library choice.
- README wording.

## Not decided here

- Publishing to npm and creating the GitHub repo: the author does these,
  or approves them, when the build is done.
