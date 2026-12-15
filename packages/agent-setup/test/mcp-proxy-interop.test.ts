import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as tomlParse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySetupPlan, buildSetupPlan, planChanges } from '../src/apply';
import { opencode } from '../src/agents/opencode';
import { parseJsonc } from '../src/config-files';
import {
  getMcpClientById,
  proxyMcpFileChanges,
  proxyMcpStatus,
  removeProxyMcpFileChanges,
  type ProxyMcpResult,
} from '../src/mcp';
import {
  DESKTOP_KIT,
  desktopBridge,
  desktopClaudeCode,
  desktopCodex,
  desktopFx,
  desktopOpencode,
} from './desktop-1-kit';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-proxy-interop-'));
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

const BASE = 'http://127.0.0.1:7384';
const MCP_URL = 'http://127.0.0.1:7384/mcp';
const tokenOf = (agent: string) =>
  `vgl_${agent}_Q2xhdWRlQ29kZVRva2VuRm9yVGVzdHMx`;
const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

async function run(result: ProxyMcpResult) {
  if (result.status !== 'planned') {
    throw new Error(`expected a plan, got ${result.reason}`);
  }
  const changes = await planChanges(result.changes);
  for (const change of changes) {
    if (change.status === 'error') throw new Error(change.error);
  }
  await applySetupPlan({
    changes,
    notes: result.notes,
    envExports: [],
    migrations: [],
  });
  return changes;
}

const add = (clientId: string) =>
  run(
    proxyMcpFileChanges(clientId, {
      home,
      baseUrl: BASE,
      token: tokenOf(clientId),
    })
  );
const pathOf = (clientId: string) =>
  getMcpClientById(clientId)!.configPath({ home });

async function seed(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

/** Runs one of 1.0's writers on the file in place. */
async function desktop(path: string, write: (text: string) => string) {
  let text = '';
  try {
    text = await readFile(path, 'utf8');
  } catch {
    // 1.0 creates the file
  }
  await writeFile(path, write(text));
  return readFile(path, 'utf8');
}

describe("Desktop 1.0's Kit writers, run after the proxy's entry", () => {
  it('Codex: 1.0 replaces the whole marked table, and no token or http_headers is left behind', async () => {
    const path = await seed(
      pathOf('codex'),
      'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "/usr/bin/true"\n'
    );
    await add('codex');
    const after = await desktop(path, desktopCodex);
    expect(after).not.toContain('vgl_');
    const parsed = tomlParse(after) as {
      model: string;
      mcp_servers: Record<string, unknown>;
    };
    expect(parsed.model).toBe('gpt-5');
    expect(parsed.mcp_servers).toEqual({
      other: { command: '/usr/bin/true' },
      kit: desktopBridge('codex'),
    });
    expect(await proxyMcpStatus('codex', { home })).toMatchObject({
      status: 'desktop-1',
    });
  });

  it('Codex: setting the entry up again after 1.0 replaces its table, inside the same markers', async () => {
    const path = await seed(pathOf('codex'), 'model = "gpt-5"\n');
    await add('codex');
    await desktop(path, desktopCodex);
    await add('codex');
    const text = await readFile(path, 'utf8');
    expect(text.match(/# >>> kit-mcp >>>/g)).toHaveLength(1);
    expect(text.match(/# <<< kit-mcp <<</g)).toHaveLength(1);
    expect(tomlParse(text)).toEqual({
      model: 'gpt-5',
      mcp_servers: {
        kit: {
          url: MCP_URL,
          http_headers: { Authorization: `Bearer ${tokenOf('codex')}` },
        },
      },
    });
    expect(text).not.toContain(DESKTOP_KIT);
  });

  it('Claude Code: 1.0 replaces the entry whole', async () => {
    const path = pathOf('claude-code');
    await add('claude-code');
    const after = await desktop(path, desktopClaudeCode);
    expect(after).not.toContain('vgl_');
    expect(JSON.parse(after).mcpServers.kit).toEqual({
      type: 'stdio',
      ...desktopBridge('claude-code'),
    });
  });

  it('OpenCode, in the shape both versions read (mcp.<name>): 1.0 replaces the entry whole', async () => {
    const path = pathOf('opencode');
    await seed(path, pretty({ theme: 'dark' }));
    await add('opencode');
    const after = await desktop(path, desktopOpencode);
    expect(after).not.toContain('vgl_');
    expect(await proxyMcpStatus('opencode', { home })).toMatchObject({
      status: 'desktop-1',
    });
  });

  it("OpenCode 2's mcp.servers: 1.0 adds its own beside the proxy's, which keeps its token (fixed in 1.0, not here)", async () => {
    const path = pathOf('opencode');
    await seed(path, pretty({ mcp: { servers: {} } }));
    await add('opencode');
    const after = parseJsonc(await desktop(path, desktopOpencode)) as {
      mcp: { servers: { kit: { url: string } }; kit: unknown };
    };
    expect(after.mcp.servers.kit.url).toBe(MCP_URL);
    expect(after.mcp.kit).toMatchObject({ type: 'local' });
  });

  it("fx: 1.0's entry under mcp is the one fx loads; the next setup takes the leftover out", async () => {
    const path = pathOf('fx');
    await add('fx');
    await desktop(path, desktopFx);
    expect(await proxyMcpStatus('fx', { home })).toMatchObject({
      status: 'desktop-1',
    });
    await add('fx');
    const text = await readFile(path, 'utf8');
    expect(JSON.parse(text)).toEqual({
      mcpServers: {
        kit: {
          type: 'http',
          url: MCP_URL,
          headers: { 'x-api-key': tokenOf('fx') },
        },
      },
    });
  });
});

describe("the markers around Codex's table", () => {
  it('keep a CRLF file CRLF', async () => {
    const path = await seed(pathOf('codex'), 'model = "gpt-5"\r\n');
    await add('codex');
    const text = await readFile(path, 'utf8');
    expect(text).toContain('# >>> kit-mcp >>>\r\n');
    expect(text).toContain('# <<< kit-mcp <<<\r\n');
    expect(text.replace(/\r\n/g, '')).not.toContain('\n');
  });

  it('leave a comment after the table outside them, with what follows', async () => {
    const path = await seed(
      pathOf('codex'),
      [
        '[mcp_servers.kit]',
        'command = "/old"',
        '',
        '# my profiles',
        '[profiles.fast]',
        'model = "gpt-5-mini"',
        '',
      ].join('\n')
    );
    await add('codex');
    const text = await readFile(path, 'utf8');
    const close = text.indexOf('# <<< kit-mcp <<<');
    expect(close).toBeGreaterThan(text.indexOf('Authorization'));
    expect(close).toBeLessThan(text.indexOf('# my profiles'));
    expect(tomlParse(text)).toMatchObject({
      profiles: { fast: { model: 'gpt-5-mini' } },
    });
  });

  it('go with the table on removal', async () => {
    const before = 'model = "gpt-5"\n';
    const path = await seed(pathOf('codex'), before);
    await add('codex');
    await run(removeProxyMcpFileChanges('codex', { home }));
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});

describe('proxyMcpStatus', () => {
  it("says none, then the proxy's with the token's agent and the port, and never holds the token", async () => {
    expect(await proxyMcpStatus('claude-code', { home })).toEqual({
      status: 'none',
      clientId: 'claude-code',
    });
    await add('claude-code');
    const status = await proxyMcpStatus('claude-code', { home });
    expect(status).toEqual({
      status: 'proxy',
      clientId: 'claude-code',
      path: pathOf('claude-code'),
      port: 7384,
      agent: 'claude-code',
    });
    expect(JSON.stringify(status)).not.toContain('vgl_');
  });

  it("reads each client's own shape: Codex's http_headers, fx's x-api-key, OpenCode's remote entry", async () => {
    for (const clientId of ['codex', 'fx', 'opencode']) {
      await add(clientId);
      expect(await proxyMcpStatus(clientId, { home })).toMatchObject({
        status: 'proxy',
        agent: clientId,
      });
    }
  });

  it('says an entry turned off is disabled, in each shape, and writing it again turns it on', async () => {
    const remote = (off: Record<string, unknown>) => ({
      type: 'remote',
      url: MCP_URL,
      ...off,
      headers: { Authorization: `Bearer ${tokenOf('opencode')}` },
    });
    const opencode = join(home, '.config', 'opencode', 'opencode.json');
    for (const doc of [
      { mcp: { kit: remote({ enabled: false }) } },
      { mcp: { servers: { kit: remote({ disabled: true }) } } },
    ]) {
      await seed(opencode, pretty(doc));
      expect(await proxyMcpStatus('opencode', { home })).toMatchObject({
        status: 'proxy',
        agent: 'opencode',
        disabled: true,
      });
      await add('opencode');
      expect(await proxyMcpStatus('opencode', { home })).not.toHaveProperty(
        'disabled'
      );
    }
    await seed(
      pathOf('codex'),
      `[mcp_servers.kit]\nurl = "${MCP_URL}"\nenabled = false\n\n[mcp_servers.kit.http_headers]\nAuthorization = "Bearer ${tokenOf('codex')}"\n`
    );
    expect(await proxyMcpStatus('codex', { home })).toMatchObject({
      status: 'proxy',
      disabled: true,
    });
    await add('codex');
    expect(await proxyMcpStatus('codex', { home })).not.toHaveProperty(
      'disabled'
    );
  });

  it("knows Desktop 1.0's bridge in either command shape", async () => {
    await seed(
      pathOf('claude-code'),
      pretty({
        mcpServers: { kit: { type: 'stdio', ...desktopBridge('claude-code') } },
      })
    );
    await seed(pathOf('fx'), desktopFx(''));
    await seed(
      getMcpClientById('claude-desktop')!.configPath({ home }),
      pretty({ mcpServers: { kit: desktopBridge('claude-desktop') } })
    );
    for (const clientId of ['claude-code', 'fx', 'claude-desktop']) {
      expect(await proxyMcpStatus(clientId, { home })).toMatchObject({
        status: 'desktop-1',
      });
    }
  });

  it('calls anything else other: a remote server, a loopback one without a local token, a stdio one', async () => {
    const path = pathOf('cursor');
    for (const kit of [
      { url: 'https://kit.vercel.sh/api/mcp' },
      { url: MCP_URL, headers: { Authorization: 'Bearer vck_someGatewayKey' } },
      { url: MCP_URL },
      { command: '/opt/my/kit', args: ['serve'] },
    ]) {
      await seed(path, pretty({ mcpServers: { kit } }));
      expect(await proxyMcpStatus('cursor', { home })).toMatchObject({
        status: 'other',
      });
    }
  });

  it('reads OpenCode as OpenCode does: .jsonc wins over .json', async () => {
    const dir = join(home, '.config', 'opencode');
    await seed(
      join(dir, 'opencode.json'),
      pretty({ mcp: { kit: { type: 'local', command: ['/opt/my/kit'] } } })
    );
    await seed(
      join(dir, 'opencode.jsonc'),
      `// mine\n${pretty({ mcp: { kit: { type: 'remote', url: MCP_URL, headers: { Authorization: `Bearer ${tokenOf('opencode')}` } } } })}`
    );
    expect(await proxyMcpStatus('opencode', { home })).toMatchObject({
      status: 'proxy',
      path: join(dir, 'opencode.jsonc'),
    });
  });

  it("reads fx's key as fx does: with an object mcp, only mcp", async () => {
    await seed(
      pathOf('fx'),
      pretty({
        mcp: { other: { type: 'local', command: ['/usr/bin/true'] } },
        mcpServers: {
          kit: {
            type: 'http',
            url: MCP_URL,
            headers: { 'x-api-key': tokenOf('fx') },
          },
        },
      })
    );
    expect(await proxyMcpStatus('fx', { home })).toEqual({
      status: 'none',
      clientId: 'fx',
    });
  });

  it('says a file is unreadable without quoting it, and knows no unknown client', async () => {
    const path = await seed(
      pathOf('codex'),
      `[mcp_servers.kit\nAuthorization = "Bearer ${tokenOf('codex')}"\n`
    );
    const status = await proxyMcpStatus('codex', { home });
    expect(status).toMatchObject({ status: 'unreadable', path });
    expect(JSON.stringify(status)).not.toContain('vgl_');
    expect(await proxyMcpStatus('zed', { home })).toEqual({
      status: 'unknown-client',
      clientId: 'zed',
    });
  });
});

describe('fx with both keys holding something that is not an object', () => {
  it('is an error, and the file keeps both values', async () => {
    const before = pretty({ mcp: 'servers', mcpServers: 'x' });
    const path = await seed(pathOf('fx'), before);
    const result = proxyMcpFileChanges('fx', {
      home,
      baseUrl: BASE,
      token: tokenOf('fx'),
    });
    if (result.status !== 'planned') throw new Error('expected a plan');
    const [change] = await planChanges(result.changes);
    expect(change.status).toBe('error');
    expect(change.error).toMatch(/fix or remove one/);
    expect(change.error).not.toContain('vgl_');
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});

describe("OpenCode's key mode with both config files", () => {
  it('takes a key left in the other file out, and creates no file for it', async () => {
    const dir = join(home, '.config', 'opencode');
    const json = await seed(
      join(dir, 'opencode.json'),
      pretty({ theme: 'dark' })
    );
    const jsonc = await seed(
      join(dir, 'opencode.jsonc'),
      `{\n  // mine\n  "provider": { "vercel": { "options": { "apiKey": "vck_old" } } }\n}\n`
    );
    const plan = await buildSetupPlan([opencode], {
      apiKey: 'vck_new',
      home,
    });
    await applySetupPlan(plan);
    expect(JSON.parse(await readFile(json, 'utf8'))).toEqual({
      theme: 'dark',
      provider: { vercel: { options: { apiKey: 'vck_new' } } },
    });
    const other = await readFile(jsonc, 'utf8');
    expect(other).toContain('// mine');
    expect(other).not.toContain('vck_old');

    await rm(jsonc);
    const again = await buildSetupPlan([opencode], { apiKey: 'vck_new', home });
    expect(again.changes.find(change => change.path === jsonc)?.status).toBe(
      'unchanged'
    );
    await applySetupPlan(again);
    await expect(readFile(jsonc, 'utf8')).rejects.toThrow();
  });
});
