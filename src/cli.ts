#!/usr/bin/env node
import fs from 'node:fs';
import os from 'node:os';
import { parseArgs } from 'node:util';
import { renderJson, renderText } from './report.js';
import { run } from './run.js';
import type { Ctx } from './types.js';

const HELP = `agent-interop: see which coding agents can see your skills, instructions and
MCP servers, and close the gaps.

Usage: agent-interop [options]

  (no options)   Report only. Changes nothing.
  --fix          Close the gaps: link skills and instruction files to
                 .agents/skills and AGENTS.md, and copy MCP servers from
                 .mcp.json into the other agents' config files.
  --dry-run      Show what --fix would do, without doing it.
  --global       Check your home folder instead of this folder (skills only;
                 MCP servers are reported, never changed).
  --all          Include agents this folder shows no sign of using.
  --json         Machine-readable output.
  --version, --help

Exit codes: 0 no gaps, 1 gaps found, 2 conflicts or errors.
`;

export interface Io {
  cwd: string;
  home: string;
  platform: NodeJS.Platform;
  colour: boolean;
  out(text: string): void;
  err(text: string): void;
}

export function main(argv: string[], io: Io): number {
  let values: Record<string, boolean | undefined>;
  try {
    ({ values } = parseArgs({
      args: argv,
      options: {
        fix: { type: 'boolean' },
        'dry-run': { type: 'boolean' },
        global: { type: 'boolean' },
        all: { type: 'boolean' },
        json: { type: 'boolean' },
        version: { type: 'boolean', short: 'v' },
        help: { type: 'boolean', short: 'h' },
      },
    }));
  } catch (err) {
    io.err(`${(err as Error).message}\nRun agent-interop --help for usage.\n`);
    return 2;
  }
  if (values.help) {
    io.out(HELP);
    return 0;
  }
  if (values.version) {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    io.out(`${pkg.version}\n`);
    return 0;
  }

  const global = values.global === true;
  const ctx: Ctx = { base: global ? io.home : io.cwd, global, all: values.all === true, platform: io.platform };
  const opts = { fix: values.fix === true, dryRun: values['dry-run'] === true };
  try {
    const result = run(ctx, opts);
    io.out(values.json ? renderJson(result) : renderText(result, { colour: io.colour, global, ...opts }));
    return result.exitCode;
  } catch (err) {
    io.err(`agent-interop: ${(err as Error).message}\n`);
    return 2;
  }
}

const invokedDirectly = (() => {
  try {
    return process.argv[1] !== undefined && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url));
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  process.exitCode = main(process.argv.slice(2), {
    cwd: process.cwd(),
    home: os.homedir(),
    platform: process.platform,
    colour: process.stdout.isTTY === true && !process.env.NO_COLOR,
    out: (t) => process.stdout.write(t),
    err: (t) => process.stderr.write(t),
  });
}
