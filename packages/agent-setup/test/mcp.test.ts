import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as tomlParse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySetupPlan, buildSetupPlan } from '../src/apply';
import { codex } from '../src/agents/codex';
import { opencode } from '../src/agents/opencode';
import { parseJsonc } from '../src/config-files';
import { renderDiff } from '../src/diff';
import {
  MCP_CLIENTS,
  buildMcpPlan,
  detectMcpClients,
  getMcpClientById,
  mcpFileChanges,
  mcpSecrets,
  type McpServer,
} from '../src/mcp';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-mcp-'));
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'PI_CODING_AGENT_DIR',
    'XDG_CONFIG_HOME',
    'APPDATA',
  ]) {
    vi.stubEnv(name, '');
  }
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const stdio: McpServer = {
  name: 'kit',
  transport: 'stdio',
  command: '/usr/local/bin/kit',
  args: ['mcp', '--agent', 'x'],
};
const http: McpServer = {
  name: 'vercel',
  transport: 'http',
  url: 'https://mcp.vercel.com',
};

async function apply(
  clientId: string,
  servers: McpServer[],
  remove?: string[]
) {
  const client = getMcpClientById(clientId)!;
  const plan = await buildMcpPlan([client], { home, servers, remove });
  await applySetupPlan(plan);
  return { client, plan, path: client.configPath({ home }) };
}

const json = async (path: string) => JSON.parse(await readFile(path, 'utf8'));

describe('mcpSecrets', () => {
  it('masks env and header values in previews, old and new', async () => {
    const path = join(home, '.cursor', 'mcp.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify(
        {
          mcpServers: { gh: { command: 'gh', env: { T: 'ghp_oldtoken123' } } },
        },
        null,
        2
      )
    );
    const plan = await buildMcpPlan([getMcpClientById('cursor')!], {
      home,
      servers: [
        {
          ...stdio,
          env: { TOKEN: 'kit_newtoken456', QUOTED: 'a"b\nquoted_secret' },
        },
        { ...http, headers: { Authorization: 'Bearer sk_header789' } },
      ],
    });
    const [change] = plan.changes;
    const diff = renderDiff(change.current!, change.next!, {
      secrets: mcpSecrets(plan.changes),
      context: 99,
    });
    expect(diff).toContain('"TOKEN"');
    for (const secret of ['oldtoken', 'newtoken', 'sk_header', 'quoted_sec']) {
      expect(diff).not.toContain(secret);
    }
  });
});

describe('MCP clients', () => {
  it('Claude Code: user-scope servers in .claude.json', async () => {
    const { path } = await apply('claude-code', [stdio, http]);
    expect(path).toBe(join(home, '.claude.json'));
    expect((await json(path)).mcpServers).toEqual({
      kit: {
        type: 'stdio',
        command: '/usr/local/bin/kit',
        args: ['mcp', '--agent', 'x'],
      },
      vercel: { type: 'http', url: 'https://mcp.vercel.com' },
    });
  });

  it('Claude Desktop: stdio only, remote servers come back as a note', async () => {
    const { plan, path } = await apply('claude-desktop', [stdio, http]);
    expect((await json(path)).mcpServers).toEqual({
      kit: { command: '/usr/local/bin/kit', args: ['mcp', '--agent', 'x'] },
    });
    expect(plan.notes[0].actionRequired).toBe(true);
    expect(plan.notes[0].notes[0]).toMatch(/can't load "vercel"/);
  });

  it('Codex: [mcp_servers.<name>] tables, HTTP headers as http_headers', async () => {
    const withHeaders: McpServer = {
      ...http,
      headers: { Authorization: 'Bearer t' },
    };
    const { path } = await apply('codex', [stdio, withHeaders]);
    expect(path).toBe(join(home, '.codex', 'config.toml'));
    expect(tomlParse(await readFile(path, 'utf8'))).toEqual({
      mcp_servers: {
        kit: { command: '/usr/local/bin/kit', args: ['mcp', '--agent', 'x'] },
        vercel: {
          url: 'https://mcp.vercel.com',
          http_headers: { Authorization: 'Bearer t' },
        },
      },
    });
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600);
    }
  });

  it('Cursor: mcpServers in ~/.cursor/mcp.json', async () => {
    const { path } = await apply('cursor', [stdio, http]);
    expect((await json(path)).mcpServers).toEqual({
      kit: { command: '/usr/local/bin/kit', args: ['mcp', '--agent', 'x'] },
      vercel: { url: 'https://mcp.vercel.com' },
    });
  });

  it('VS Code: typed servers in mcp.json, comments kept', async () => {
    const client = getMcpClientById('vscode')!;
    const path = client.configPath({ home });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{\n  // mine\n  "servers": {}\n}\n');
    await apply('vscode', [stdio, http]);
    const text = await readFile(path, 'utf8');
    expect(text).toContain('// mine');
    expect(text).toContain('"type": "stdio"');
    expect(text).toContain('"type": "http"');
  });

  it('OpenCode: one command array, enabled; fx: the shape fx mcp add writes', async () => {
    const env: McpServer = { ...stdio, env: { TOKEN: 't' } };
    const opencode = await apply('opencode', [env, http]);
    expect((await json(opencode.path)).mcp).toEqual({
      kit: {
        type: 'local',
        command: ['/usr/local/bin/kit', 'mcp', '--agent', 'x'],
        enabled: true,
        environment: { TOKEN: 't' },
      },
      vercel: { type: 'remote', url: 'https://mcp.vercel.com', enabled: true },
    });
    const fx = await apply('fx', [env, http]);
    expect(await json(fx.path)).toEqual({
      mcpServers: {
        kit: {
          command: '/usr/local/bin/kit',
          args: ['mcp', '--agent', 'x'],
          env: { TOKEN: 't' },
        },
        vercel: { type: 'http', url: 'https://mcp.vercel.com' },
      },
    });
  });

  it('Pi: mcpServers in mcp.json in its agent dir, which $PI_CODING_AGENT_DIR moves', async () => {
    const { path } = await apply('pi', [stdio, http]);
    expect(path).toBe(join(home, '.pi', 'agent', 'mcp.json'));
    expect(await json(path)).toEqual({
      mcpServers: {
        kit: { command: '/usr/local/bin/kit', args: ['mcp', '--agent', 'x'] },
        vercel: { url: 'https://mcp.vercel.com' },
      },
    });
    vi.stubEnv('PI_CODING_AGENT_DIR', join(home, 'elsewhere'));
    expect(getMcpClientById('pi')!.configPath({ home })).toBe(
      join(home, 'elsewhere', 'mcp.json')
    );
  });

  it("Pi with pi-mcp-adapter in its settings: the adapter's mcp-adapter.json, whatever the package's source", async () => {
    const dir = join(home, '.pi', 'agent');
    const pathFor = async (settings: unknown) => {
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, 'settings.json'), JSON.stringify(settings));
      return getMcpClientById('pi')!.configPath({ home });
    };
    for (const entry of [
      'npm:pi-mcp-adapter@3.1.0',
      'npm:pi-mcp-adapter',
      'git:github.com/someone/pi-mcp-adapter',
      'https://github.com/someone/pi-mcp-adapter.git',
      '/Users/someone/src/pi-mcp-adapter',
      { source: 'npm:pi-mcp-adapter@3.1.0', skills: [] },
    ]) {
      expect(await pathFor({ packages: [entry] })).toBe(
        join(dir, 'mcp-adapter.json')
      );
    }
    for (const settings of [
      {},
      { packages: 'npm:pi-mcp-adapter' },
      { packages: ['npm:pi-mcp-adapter-tools', 'npm:not-pi-mcp-adapter'] },
      { packages: [{ extensions: ['pi-mcp-adapter'] }] },
    ]) {
      expect(await pathFor(settings)).toBe(join(dir, 'mcp.json'));
    }
    await writeFile(join(dir, 'settings.json'), '{ "packages": [');
    expect(getMcpClientById('pi')!.configPath({ home })).toBe(
      join(dir, 'mcp.json')
    );
  });

  it('warns that fx refuses an Authorization header', async () => {
    const plan = await buildMcpPlan([getMcpClientById('fx')!], {
      home,
      servers: [{ ...http, headers: { Authorization: 'Bearer t' } }],
    });
    expect(plan.notes[0].notes[0]).toMatch(/Authorization header/);
  });
});

describe('replacing and removing servers', () => {
  it('replaces an entry whole and leaves other servers and settings alone', async () => {
    const path = join(home, '.cursor', 'mcp.json');
    await mkdir(dirname(path), { recursive: true });
    await writeFile(
      path,
      JSON.stringify({
        theme: 'dark',
        mcpServers: {
          kit: { url: 'https://old', headers: { a: 'b' } },
          other: { command: 'o' },
        },
      })
    );
    await apply('cursor', [stdio]);
    expect(await json(path)).toEqual({
      theme: 'dark',
      mcpServers: {
        kit: { command: '/usr/local/bin/kit', args: ['mcp', '--agent', 'x'] },
        other: { command: 'o' },
      },
    });
  });

  it('plans no change when the entry already matches', async () => {
    await apply('cursor', [stdio]);
    const plan = await buildMcpPlan([getMcpClientById('cursor')!], {
      home,
      servers: [stdio],
    });
    expect(plan.changes[0].status).toBe('unchanged');
  });

  it('removes servers, and creates no file just to remove from it', async () => {
    const empty = await buildMcpPlan([getMcpClientById('cursor')!], {
      home,
      remove: ['kit'],
    });
    expect(empty.changes[0].status).toBe('unchanged');
    await apply('cursor', [stdio, http]);
    const { path } = await apply('cursor', [], ['kit']);
    expect(Object.keys((await json(path)).mcpServers)).toEqual(['vercel']);
    const codexRun = await apply('codex', [stdio]);
    await apply('codex', [], ['kit']);
    expect(tomlParse(await readFile(codexRun.path, 'utf8'))).toEqual({});
  });

  it('rejects names that would not survive every config format', () => {
    expect(() =>
      mcpFileChanges(MCP_CLIENTS, {
        home,
        servers: [{ ...stdio, name: 'a b' }],
      })
    ).toThrow(/can't be an MCP server name/);
    expect(() =>
      mcpFileChanges(MCP_CLIENTS, { home, remove: ['__proto__'] })
    ).toThrow(/can't be an MCP server name/);
  });
});

describe('with a gateway plan', () => {
  it('writes Codex gateway settings and MCP servers in one config.toml write', async () => {
    const { changes } = mcpFileChanges([getMcpClientById('codex')!], {
      home,
      servers: [stdio],
    });
    const plan = await buildSetupPlan([codex], { apiKey: 'vck_1', home }, [], {
      extraChanges: changes,
    });
    const configToml = plan.changes.find(c => c.path.endsWith('config.toml'))!;
    expect(configToml.kinds).toEqual(['gateway', 'mcp']);
    const { receipt } = await applySetupPlan(plan);
    const parsed = tomlParse(await readFile(configToml.path, 'utf8')) as Record<
      string,
      any
    >;
    expect(parsed.mcp_servers.kit.command).toBe('/usr/local/bin/kit');
    expect(parsed.model_provider).toBeDefined();
    expect(
      receipt.entries.find(e => e.path === configToml.path)?.kinds
    ).toEqual(['gateway', 'mcp']);
  });

  it("keeps the comments in OpenCode's config through both edits", async () => {
    const path = getMcpClientById('opencode')!.configPath({ home });
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, '{\n  // my theme\n  "theme": "dark",\n}\n');
    const { changes } = mcpFileChanges([getMcpClientById('opencode')!], {
      home,
      servers: [stdio],
    });
    const plan = await buildSetupPlan(
      [opencode],
      { apiKey: 'vck_1', home },
      [],
      {
        extraChanges: changes,
      }
    );
    const config = plan.changes.find(c => c.path === path)!;
    expect(config.status).toBe('update');
    expect(config.next).toContain('// my theme');
    const parsed = parseJsonc(config.next!) as Record<string, any>;
    expect(parsed.theme).toBe('dark');
    expect(parsed.provider.vercel).toBeDefined();
    expect(parsed.mcp.kit).toBeDefined();
  });
});

describe('detectMcpClients', () => {
  it('finds clients by their config directories', async () => {
    await mkdir(join(home, '.cursor'));
    await mkdir(join(home, '.codex'));
    const ids = (await detectMcpClients(home)).map(c => c.id);
    expect(ids).toEqual(['codex', 'cursor']);
  });
});
