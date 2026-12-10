# agent-interop

See which coding agents can see your skills, instruction files and MCP
servers, and close the gaps.

Every agent reads its own folder. Claude Code reads `.claude/skills`, most
others read `.agents/skills`, Gemini CLI wants `GEMINI.md`, and each one
keeps MCP servers in a different file. `agent-interop` shows you the
result in one screen and fixes it on request.

```
$ npx agent-interop

Skills
  ✓ .agents/skills         3 skills    Codex, Cursor, Gemini CLI
  ✗ .claude/skills         missing     Claude Code sees 0 of 3 skills

Instructions
  ✓ AGENTS.md              found       Codex, Cursor, VS Code Copilot
  ✓ CLAUDE.md              not needed  Claude Code 2.1.277+ reads AGENTS.md itself
  ✗ GEMINI.md              missing     Gemini CLI sees no instructions

MCP servers
  ✓ .mcp.json              2 servers   Claude Code
  ✗ .cursor/mcp.json       missing     Cursor sees 0 of 2
  ✗ .codex/config.toml     0 servers   Codex sees 0 of 2

4 gaps. Run with --fix to close the gaps.
```

```
$ npx agent-interop --fix

  linked   .claude/skills -> .agents/skills
  linked   GEMINI.md -> AGENTS.md
  wrote    .cursor/mcp.json (github, docs from .mcp.json)
  wrote    .codex/config.toml (github, docs from .mcp.json)
```

No config file, no install. Requires Node 20 or later.

## Options

| Option | What it does |
|---|---|
| (none) | Report only. Changes nothing. |
| `--fix` | Close the gaps. |
| `--dry-run` | Show what `--fix` would do. |
| `--global` | Check your home folder instead (skills only; MCP is reported, never changed). |
| `--all` | Include agents the folder shows no sign of using. |
| `--json` | Machine-readable output. |

Exit codes: `0` no gaps, `1` gaps, `2` conflicts or errors. That makes the
plain check usable in CI.

## What `--fix` does

**Skills.** `.agents/skills` is the one real folder. `.claude/skills` (and
`.github/skills` when the repo uses Copilot) become links to it. If your
skills currently live in `.claude/skills`, they are moved to
`.agents/skills` and linked back. Gemini CLI and Cursor (Grok Build) read
`.agents/skills` themselves, so skills found in `.gemini/skills` or
`.cursor/skills` are moved there and no link is left behind. If your
skills are already linked one by one, that style is kept and only the
missing links are added. Skills that only one agent uses, in a folder
that shows no other agent, are a note and are left where they are.

**Instruction files.** `AGENTS.md` is the one real file. A lone `CLAUDE.md`
is only renamed to `AGENTS.md` when the folder shows another agent in use;
otherwise it is a note, not a gap. Claude Code reads
it directly when there is no `CLAUDE.md`. A `CLAUDE.md` that mentions
`@AGENTS.md` (outside code blocks) is treated as linked, so Claude-only
notes can stay in it. `.claude/CLAUDE.md` is handled the same way. An
empty file on either side is replaced rather than reported as a conflict. `GEMINI.md` is linked to `AGENTS.md` when the repo uses Gemini CLI.

**MCP servers.** These are copied, because every agent uses a different
format. `.mcp.json` is the source of truth. Its servers are written into
`.cursor/mcp.json`, `.codex/config.toml` and `.gemini/settings.json`,
translating environment-variable references where the agent has an
equivalent. Only agents the repo already uses get a file, unless you pass
`--all`.

## What it will not do

- **Overwrite skills or instructions.** If two places hold different
  content under the same name, it reports a conflict and stops.
- **Touch anything else in a config file.** Other settings, comments and
  servers that are not in `.mcp.json` are left as they are.
- **Remove servers.** Deleting a server from `.mcp.json` does not delete
  it elsewhere; the report lists it as `extra` so you can.
- **Write through a link.** A config file that is a link (to a dotfiles
  folder, a shared file, or `.mcp.json` itself) is reported and left alone.
- **Carry over settings it does not know.** `cwd`, `timeout` and similar
  keys stay in `.mcp.json`; the report says which.
- **Write to your home-folder MCP config.** `~/.claude.json` also holds
  app state.

For MCP, `.mcp.json` wins: a server that differs in another agent's file
is rewritten from it. Use `--dry-run` first if you are unsure.

## Limits

- It checks the folder you run it in. In a monorepo, run it per package;
  it looks up to the top of the repository only to see which agents are
  in use.
- `.DS_Store` and similar system files are ignored when comparing skills
  and are not moved.
- `--dry-run` describes each change against the folder as it is now. In
  the rare case where two agent folders both need merging, the real run
  handles the second one after the first and may report a conflict the
  dry run did not.
- When a Codex server is rewritten, comments inside that server's table
  are not kept. Everything outside it is.
- If `.agents/skills` or `AGENTS.md` is already a link to an agent's own
  copy, that counts as shared and is left as it is.
- VS Code reads the same `.mcp.json` behind an experimental setting, so
  its MCP config is reported, not written.
- A server that uses a reference an agent cannot express (for example
  `${PORT:-3000}` for Cursor, or `${VAR}` inside a command for Codex) is
  skipped for that agent and listed.
- Windows: folders are linked with junctions, which are local to your
  machine, so run `--fix` after cloning. This path is covered by tests
  but has not been run on a real Windows machine yet.
- Agent file locations were taken from each vendor's documentation on
  2026-12-09. They change; please open an issue when one does.

## Development

```
npm install
npm test
npm run build
```

See [CHANGELOG.md](CHANGELOG.md). MIT licence.
