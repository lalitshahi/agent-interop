import { parse as parseToml } from 'smol-toml';
import { describe, expect, it } from 'vitest';
import { at, check, exists, fix, kindAt, read, repo, snapshot } from './helpers.js';

const SOURCE = JSON.stringify(
  {
    mcpServers: {
      files: { command: 'npx', args: ['-y', 'files-mcp', '${ROOT}'], env: { TOKEN: '${TOKEN}', MODE: 'fast' } },
      docs: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_KEY}', 'X-Team': 'core' } },
    },
  },
  null,
  2,
);

describe('mcp: source', () => {
  it('reports .mcp.json and ignores agents the repo does not use', async () => {
    const r = check(repo({ '.mcp.json': SOURCE }));
    expect(at(r, '.mcp.json')[0]).toMatchObject({ kind: 'ok', status: '2 servers' });
    expect(r.findings.filter((f) => f.section === 'mcp')).toHaveLength(1);
    expect(r.exitCode).toBe(0);
  });

  it('invalid .mcp.json is an error and nothing is written', async () => {
    const root = repo({ '.mcp.json': '{ "mcpServers": ', '.cursor/': '' });
    const before = snapshot(root);
    const r = fix(root);
    expect(at(r, '.mcp.json')[0]).toMatchObject({ kind: 'error' });
    expect(r.exitCode).toBe(2);
    expect(snapshot(root)).toEqual(before);
  });

  it('accepts comments and trailing commas in .mcp.json', async () => {
    const r = check(repo({ '.mcp.json': '{\n  // servers\n  "mcpServers": { "a": { "command": "x" }, },\n}\n' }));
    expect(at(r, '.mcp.json')[0]).toMatchObject({ kind: 'ok', status: '1 server' });
  });

  it('no .mcp.json but a target has servers: a note, and fix does nothing', async () => {
    const root = repo({ '.cursor/mcp.json': '{"mcpServers":{"a":{"command":"x"}}}' });
    const r = fix(root);
    expect(at(r, '.cursor/mcp.json')[0]).toMatchObject({ kind: 'note', detail: 'no .mcp.json to compare with' });
    expect(r.done).toEqual([]);
    expect(r.exitCode).toBe(0);
  });
});

describe('mcp: Cursor', () => {
  it('missing file: gap, fix creates it with ${env:NAME} references', async () => {
    const root = repo({ '.mcp.json': SOURCE, '.cursor/': '' });
    expect(at(check(root), '.cursor/mcp.json')[0]).toMatchObject({ kind: 'gap', status: 'missing', detail: 'Cursor sees 0 of 2' });
    expect(fix(root).exitCode).toBe(0);
    expect(JSON.parse(read(root, '.cursor/mcp.json'))).toEqual({
      mcpServers: {
        files: { type: 'stdio', command: 'npx', args: ['-y', 'files-mcp', '${env:ROOT}'], env: { TOKEN: '${env:TOKEN}', MODE: 'fast' } },
        docs: { url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${env:DOCS_KEY}', 'X-Team': 'core' } },
      },
    });
  });

  it('a differing server is rewritten from .mcp.json; comments, other keys and other servers survive', async () => {
    const target = [
      '{',
      '  // team servers',
      '  "mcpServers": {',
      '    "files": { "command": "node", "args": ["old.js"], "envFile": ".env" },',
      '    "mine": { "command": "local" }',
      '  }',
      '}',
      '',
    ].join('\n');
    const root = repo({ '.mcp.json': SOURCE, '.cursor/mcp.json': target });
    const r = check(root);
    expect(at(r, '.cursor/mcp.json')[0]).toMatchObject({ kind: 'gap', detail: 'Cursor sees 0 of 2; differs from .mcp.json: files' });
    expect(at(r, '.cursor/mcp.json').find((f) => f.status === 'extra')).toMatchObject({ kind: 'note', detail: 'not in .mcp.json: mine' });

    const fixed = fix(root);
    expect(fixed.exitCode).toBe(0);
    const text = read(root, '.cursor/mcp.json');
    expect(text).toContain('// team servers');
    const servers = (await import('jsonc-parser')).parse(text).mcpServers;
    expect(servers.files).toMatchObject({ command: 'npx', envFile: '.env', env: { TOKEN: '${env:TOKEN}', MODE: 'fast' } });
    expect(servers.mine).toEqual({ command: 'local' });
    expect(servers.docs.url).toBe('https://example.com/mcp');
  });

  it('a ${NAME:-default} value cannot be expressed: skipped with a note, no gap', async () => {
    const source = JSON.stringify({ mcpServers: { a: { command: 'x', args: ['${PORT:-3000}'] } } });
    const root = repo({ '.mcp.json': source, '.cursor/': '' });
    const r = fix(root);
    expect(at(r, '.cursor/mcp.json')[0]).toMatchObject({ kind: 'note', status: 'skipped' });
    expect(exists(root, '.cursor/mcp.json')).toBe(false);
    expect(r.exitCode).toBe(0);
  });

  it('invalid target JSON is an error and is left untouched', async () => {
    const root = repo({ '.mcp.json': SOURCE, '.cursor/mcp.json': '{ nope' });
    const r = fix(root);
    expect(kindAt(r, '.cursor/mcp.json')).toEqual(['error']);
    expect(read(root, '.cursor/mcp.json')).toBe('{ nope');
    expect(r.exitCode).toBe(2);
  });

  it('editing .mcp.json after a fix shows the target as stale, and a second fix is a no-op', async () => {
    const root = repo({ '.mcp.json': SOURCE, '.cursor/': '' });
    fix(root);
    const before = snapshot(root);
    expect(fix(root).done).toEqual([]);
    expect(snapshot(root)).toEqual(before);

    const changed = JSON.parse(SOURCE);
    changed.mcpServers.files.args = ['-y', 'files-mcp@2'];
    (await import('node:fs')).writeFileSync(`${root}/.mcp.json`, JSON.stringify(changed));
    expect(at(check(root), '.cursor/mcp.json')[0]).toMatchObject({ kind: 'gap', detail: 'Cursor sees 1 of 2; differs from .mcp.json: files' });
  });
});

describe('mcp: Gemini CLI', () => {
  it('writes into settings.json without disturbing other settings; HTTP uses httpUrl', async () => {
    const settings = '{\n  // my settings\n  "theme": "dark"\n}\n';
    const root = repo({ '.mcp.json': SOURCE, '.gemini/settings.json': settings });
    expect(fix(root).exitCode).toBe(0);
    const text = read(root, '.gemini/settings.json');
    expect(text).toContain('// my settings');
    const parsed = (await import('jsonc-parser')).parse(text);
    expect(parsed.theme).toBe('dark');
    expect(parsed.mcpServers.docs).toEqual({ httpUrl: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_KEY}', 'X-Team': 'core' } });
    expect(parsed.mcpServers.files.args).toEqual(['-y', 'files-mcp', '${ROOT}']);
  });

  it('SSE servers use url', async () => {
    const source = JSON.stringify({ mcpServers: { s: { type: 'sse', url: 'https://e.com/sse' } } });
    const root = repo({ '.mcp.json': source, '.gemini/': '' });
    fix(root);
    expect(JSON.parse(read(root, '.gemini/settings.json')).mcpServers.s).toEqual({ url: 'https://e.com/sse' });
  });
});

describe('mcp: Codex', () => {
  const CODEX_SOURCE = JSON.stringify({
    mcpServers: {
      files: { command: 'npx', args: ['-y', 'files-mcp'], env: { TOKEN: '${TOKEN}', MODE: 'fast' } },
      docs: { type: 'http', url: 'https://example.com/mcp', headers: { Authorization: 'Bearer ${DOCS_KEY}', 'X-Team': 'core', 'X-Key': '${TEAM_KEY}' } },
    },
  });

  it('creates config.toml with the Codex equivalents of env references', async () => {
    const root = repo({ '.mcp.json': CODEX_SOURCE, '.codex/': '' });
    expect(fix(root).exitCode).toBe(0);
    expect(parseToml(read(root, '.codex/config.toml'))).toEqual({
      mcp_servers: {
        files: { command: 'npx', args: ['-y', 'files-mcp'], env_vars: ['TOKEN'], env: { MODE: 'fast' } },
        docs: {
          url: 'https://example.com/mcp',
          bearer_token_env_var: 'DOCS_KEY',
          http_headers: { 'X-Team': 'core' },
          env_http_headers: { 'X-Key': 'TEAM_KEY' },
        },
      },
    });
  });

  it('servers Codex cannot express are skipped with a note', async () => {
    const source = JSON.stringify({
      mcpServers: {
        a: { command: 'x', args: ['${ROOT}'] },
        b: { type: 'sse', url: 'https://e.com/sse' },
        c: { command: 'x', env: { A: '${B}' } },
      },
    });
    const root = repo({ '.mcp.json': source, '.codex/': '' });
    const r = fix(root);
    expect(at(r, '.codex/config.toml').map((f) => f.status)).toEqual(['skipped', 'skipped', 'skipped']);
    expect(exists(root, '.codex/config.toml')).toBe(false);
    expect(r.exitCode).toBe(0);
  });

  it('an update replaces only that server; everything else is byte-identical', async () => {
    const head = ['# my codex config', 'model = "gpt-x"', '', '[features]', 'web = true # keep', ''].join('\n');
    const mine = ['# my own server', '[mcp_servers.mine]', 'command = "local"', ''].join('\n');
    const old = ['[mcp_servers.files]', 'command = "node"', 'startup_timeout_sec = 20', '', '[mcp_servers.files.env]', 'OLD = "1"', ''].join('\n');
    const root = repo({ '.mcp.json': CODEX_SOURCE, '.codex/config.toml': `${head}\n${old}\n${mine}` });
    expect(at(check(root), '.codex/config.toml')[0]).toMatchObject({ kind: 'gap', detail: 'Codex sees 0 of 2; differs from .mcp.json: files' });

    expect(fix(root).exitCode).toBe(0);
    const text = read(root, '.codex/config.toml');
    expect(text.startsWith(`${head}\n`)).toBe(true);
    expect(text).toContain(mine);
    const doc = parseToml(text) as any;
    expect(doc.mcp_servers.files).toEqual({ command: 'npx', args: ['-y', 'files-mcp'], env_vars: ['TOKEN'], env: { MODE: 'fast' }, startup_timeout_sec: 20 });
    expect(doc.mcp_servers.mine).toEqual({ command: 'local' });
    expect(doc.mcp_servers.docs.bearer_token_env_var).toBe('DOCS_KEY');
    expect(doc.features).toEqual({ web: true });

    const before = snapshot(root);
    expect(fix(root).done).toEqual([]);
    expect(snapshot(root)).toEqual(before);
  });

  it('a server written as an inline table cannot be edited safely: error, untouched', async () => {
    const toml = 'mcp_servers = { files = { command = "node" } }\n';
    const root = repo({ '.mcp.json': CODEX_SOURCE, '.codex/config.toml': toml });
    const r = fix(root);
    expect(kindAt(r, '.codex/config.toml')).toEqual(['error']);
    expect(read(root, '.codex/config.toml')).toBe(toml);
    expect(r.exitCode).toBe(2);
  });

  it('invalid TOML is an error and is left untouched', async () => {
    const root = repo({ '.mcp.json': CODEX_SOURCE, '.codex/config.toml': '[oops' });
    const r = fix(root);
    expect(kindAt(r, '.codex/config.toml')).toEqual(['error']);
    expect(read(root, '.codex/config.toml')).toBe('[oops');
  });
});

describe('mcp: notes', () => {
  it('VS Code is a note, never written', async () => {
    const root = repo({ '.mcp.json': SOURCE, '.vscode/mcp.json': '{"servers":{}}' });
    const r = fix(root);
    expect(at(r, '.vscode/mcp.json')[0]).toMatchObject({ kind: 'note', status: 'not managed' });
    expect(read(root, '.vscode/mcp.json')).toBe('{"servers":{}}');
  });

  it('--all writes for every agent', async () => {
    const root = repo({ '.mcp.json': SOURCE });
    fix(root, { all: true });
    expect(exists(root, '.cursor/mcp.json')).toBe(true);
    expect(exists(root, '.gemini/settings.json')).toBe(true);
    // Codex can express docs (bearer token) but not files (a ${ROOT} argument).
    expect(Object.keys((parseToml(read(root, '.codex/config.toml')) as any).mcp_servers)).toEqual(['docs']);
  });

  it('--global only reports home-folder MCP', async () => {
    const home = repo({ '.claude.json': '{"mcpServers":{"a":{"command":"x"}},"other":1}', '.cursor/mcp.json': '{"mcpServers":{}}' });
    const before = snapshot(home);
    const r = fix(home, { global: true });
    expect(at(r, '.claude.json')[0]).toMatchObject({ kind: 'note', status: '1 server' });
    expect(at(r, '.cursor/mcp.json')).toEqual([]);
    expect(snapshot(home)).toEqual(before);
    expect(r.exitCode).toBe(0);
  });
});
