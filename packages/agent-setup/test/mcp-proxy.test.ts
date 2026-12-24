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
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applySetupPlan, buildSetupPlan, planChanges } from '../src/apply';
import { parseJsonc } from '../src/config-files';
import { scrubSecretText, scrubSecretValues } from '../src/secrets';
import { renderDiff } from '../src/diff';
import {
  proxyMcpClientIds,
  PROXY_MCP_PATH,
  ProxyMcpInputError,
  getMcpClientById,
  mcpFileChanges,
  mcpSecrets,
  planProxyMcp,
  proxyMcpFileChanges,
  proxyMcpStatus,
  proxyMcpUrl,
  removeProxyMcpFileChanges,
  type McpServer,
  type ProxyMcpResult,
} from '../src/mcp';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-proxy-mcp-'));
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
const KIT = '/Users/someone/.config/kit/bin/kit';
/** AI Gateway Local's installed program, as a host passes it for clients that take only programs. */
const BINARY =
  '/Users/someone/Library/Application Support/Vercel/ai-gateway-local-alpha/bin/ai-gateway-local';
const bridgeArgs = (agent: string) => [
  'mcp',
  '--agent',
  agent,
  '--url',
  'https://kit.vercel.sh',
];

function planned(result: ProxyMcpResult) {
  if (result.status !== 'planned') {
    throw new Error(`expected a plan, got ${result.reason}`);
  }
  return result;
}

async function run(result: ProxyMcpResult) {
  const { changes, notes } = planned(result);
  const plan = {
    changes: await planChanges(changes),
    notes,
    envExports: [],
    migrations: [],
  };
  const applied = await applySetupPlan(plan);
  return { plan, ...applied };
}

const add = (clientId: string) =>
  run(
    proxyMcpFileChanges(clientId, {
      home,
      baseUrl: BASE,
      token: tokenOf(clientId),
      binary: BINARY,
    })
  );
const remove = (clientId: string) =>
  run(removeProxyMcpFileChanges(clientId, { home }));
const pathOf = (clientId: string) =>
  getMcpClientById(clientId)!.configPath({ home });

async function seed(clientId: string, text: string) {
  const path = pathOf(clientId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

describe('proxyMcpUrl', () => {
  it('is the base URL plus the one MCP path', () => {
    expect(PROXY_MCP_PATH).toBe('/mcp');
    expect(proxyMcpUrl(BASE)).toBe(MCP_URL);
    expect(proxyMcpUrl(`${BASE}/`)).toBe(MCP_URL);
    expect(proxyMcpUrl('http://localhost:7395')).toBe(
      'http://localhost:7395/mcp'
    );
  });

  it('takes only plain http on this machine', () => {
    for (const url of [
      'https://127.0.0.1:7384',
      'http://ai-gateway.vercel.sh',
      'http://127.0.0.1:7384/?team=x',
      'http://user:pw@127.0.0.1:7384',
      'not a url',
    ]) {
      expect(() => proxyMcpUrl(url)).toThrow();
    }
  });
});

describe('the entry each client gets', () => {
  it('Claude Code: an http server with a bearer header', async () => {
    const { plan } = await add('claude-code');
    const path = pathOf('claude-code');
    expect(path).toBe(join(home, '.claude.json'));
    expect(await readFile(path, 'utf8')).toBe(
      `${JSON.stringify(
        {
          mcpServers: {
            kit: {
              type: 'http',
              url: MCP_URL,
              headers: { Authorization: `Bearer ${tokenOf('claude-code')}` },
            },
          },
        },
        null,
        2
      )}\n`
    );
    expect(plan.changes[0].ownerIds).toEqual(['claude-code']);
  });

  it("Codex: [mcp_servers.kit] with http_headers, inside Desktop 1.0's kit-mcp markers", async () => {
    await add('codex');
    expect(await readFile(pathOf('codex'), 'utf8')).toBe(
      [
        '# >>> kit-mcp >>>',
        '[mcp_servers.kit]',
        `url = "${MCP_URL}"`,
        '',
        '[mcp_servers.kit.http_headers]',
        `Authorization = "Bearer ${tokenOf('codex')}"`,
        '# <<< kit-mcp <<<',
        '',
      ].join('\n')
    );
  });

  it('OpenCode: a remote server with OAuth turned off', async () => {
    await add('opencode');
    expect(JSON.parse(await readFile(pathOf('opencode'), 'utf8'))).toEqual({
      mcp: {
        kit: {
          type: 'remote',
          url: MCP_URL,
          enabled: true,
          headers: { Authorization: `Bearer ${tokenOf('opencode')}` },
          oauth: false,
        },
      },
    });
  });

  it('Pi: a url with a bearer header, in mcp.json', async () => {
    const { plan } = await add('pi');
    const path = pathOf('pi');
    expect(path).toBe(join(home, '.pi', 'agent', 'mcp.json'));
    expect(await readFile(path, 'utf8')).toBe(
      pretty({
        mcpServers: {
          kit: {
            url: MCP_URL,
            headers: { Authorization: `Bearer ${tokenOf('pi')}` },
          },
        },
      })
    );
    expect(plan.changes[0].ownerIds).toEqual(['pi']);
    expect(await proxyMcpStatus('pi', { home })).toEqual({
      status: 'proxy',
      clientId: 'pi',
      path,
      port: 7384,
      agent: 'pi',
    });
  });

  it('Cursor: not offered the entry (the proxy refuses its Origin), and a removal still takes out one written before', async () => {
    expect(proxyMcpClientIds()).not.toContain('cursor');
    expect(
      proxyMcpFileChanges('cursor', {
        home,
        baseUrl: BASE,
        token: tokenOf('cursor'),
      })
    ).toMatchObject({
      status: 'skipped',
      reason: 'not-offered',
      message: expect.stringContaining('Origin'),
    });
    const path = await seed(
      'cursor',
      pretty({ mcpServers: { kit: { url: MCP_URL } } })
    );
    await remove('cursor');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({});
  });

  it('VS Code: not offered the entry, and a removal still takes out one written before', async () => {
    expect(proxyMcpClientIds()).not.toContain('vscode');
    expect(
      proxyMcpFileChanges('vscode', {
        home,
        baseUrl: BASE,
        token: tokenOf('vscode'),
      })
    ).toMatchObject({ status: 'skipped', reason: 'not-offered' });
    const path = await seed(
      'vscode',
      pretty({ servers: { kit: { type: 'http', url: MCP_URL } } })
    );
    await remove('vscode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({});
  });

  it('fx: the token in x-api-key under mcpServers, no Authorization and no oauth key (fx refuses both)', async () => {
    const { plan } = await add('fx');
    expect(await readFile(pathOf('fx'), 'utf8')).toBe(
      `${JSON.stringify(
        {
          mcpServers: {
            kit: {
              type: 'http',
              url: MCP_URL,
              headers: { 'x-api-key': tokenOf('fx') },
            },
          },
        },
        null,
        2
      )}\n`
    );
    expect(plan.notes.flatMap(n => n.notes).join('\n')).not.toMatch(
      /Authorization/
    );
  });

  it('keeps every file holding a token owner-only', async () => {
    if (process.platform === 'win32') return;
    for (const clientId of proxyMcpClientIds()) {
      const path = await seed(clientId, '');
      await writeFile(path, clientId === 'codex' ? '' : '{}\n', {
        mode: 0o644,
      });
      await add(clientId);
      // Claude Desktop's bridge holds no token, so its file keeps its mode.
      expect([clientId, (await stat(path)).mode & 0o777]).toEqual([
        clientId,
        clientId === 'claude-desktop' ? 0o644 : 0o600,
      ]);
    }
  });

  it('plans no change when the entry is already there', async () => {
    await add('codex');
    const again = planned(
      proxyMcpFileChanges('codex', {
        home,
        baseUrl: BASE,
        token: tokenOf('codex'),
      })
    );
    const [change] = await planChanges(again.changes);
    expect(change.status).toBe('unchanged');
  });
});

describe("over Desktop 1.0's stdio kit entry", () => {
  it('Claude Code: replaced whole, other servers and settings kept', async () => {
    const path = await seed(
      'claude-code',
      `${JSON.stringify(
        {
          numStartups: 3,
          mcpServers: {
            other: { type: 'stdio', command: '/usr/bin/true', args: [] },
            kit: {
              type: 'stdio',
              command: KIT,
              args: bridgeArgs('claude-code'),
            },
          },
        },
        null,
        2
      )}\n`
    );
    await add('claude-code');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      numStartups: 3,
      mcpServers: {
        other: { type: 'stdio', command: '/usr/bin/true', args: [] },
        kit: {
          type: 'http',
          url: MCP_URL,
          headers: { Authorization: `Bearer ${tokenOf('claude-code')}` },
        },
      },
    });
  });

  it('Codex: the marked table is replaced, and the markers wrap the new one', async () => {
    const path = await seed(
      'codex',
      [
        'model = "gpt-5"',
        '',
        '[mcp_servers.other]',
        'command = "/usr/bin/true"',
        '',
        '# >>> kit-mcp >>>',
        '[mcp_servers.kit]',
        `command = "${KIT}"`,
        `args = ${JSON.stringify(bridgeArgs('codex'))}`,
        '# <<< kit-mcp <<<',
        '',
      ].join('\n')
    );
    await add('codex');
    expect(await readFile(path, 'utf8')).toBe(
      [
        'model = "gpt-5"',
        '',
        '[mcp_servers.other]',
        'command = "/usr/bin/true"',
        '',
        '# >>> kit-mcp >>>',
        '[mcp_servers.kit]',
        `url = "${MCP_URL}"`,
        '',
        '[mcp_servers.kit.http_headers]',
        `Authorization = "Bearer ${tokenOf('codex')}"`,
        '# <<< kit-mcp <<<',
        '',
      ].join('\n')
    );
  });

  it('OpenCode and fx: no command, args or environment left behind', async () => {
    const stdio: Record<string, [string[], object]> = {
      opencode: [
        ['mcp'],
        {
          type: 'local',
          command: [KIT, ...bridgeArgs('opencode')],
          enabled: true,
        },
      ],
      fx: [
        ['mcp'],
        {
          type: 'local',
          command: [KIT, ...bridgeArgs('fx')],
          enabled: true,
          environment: { FX_MCP_PROTOCOL_VERSION: '2026-07-28' },
        },
      ],
    };
    for (const [clientId, [[container], entry]] of Object.entries(stdio)) {
      const path = await seed(
        clientId,
        JSON.stringify({ [container]: { kit: entry } }, null, 2)
      );
      await add(clientId);
      const kit = JSON.parse(await readFile(path, 'utf8'))[container].kit;
      expect(kit.url).toBe(MCP_URL);
      for (const stale of ['command', 'args', 'environment']) {
        expect(kit).not.toHaveProperty(stale);
      }
    }
  });
});

const pretty = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
describe('fx keeps its servers in the key the file already uses', () => {
  // What `fx mcp add` writes today.
  const fxServers = {
    github: {
      type: 'http',
      url: 'https://api.githubcopilot.com/mcp',
      headers: { 'X-Mode': 'ro' },
    },
    local: { command: '/usr/bin/true', args: ['-x'], env: { A: 'b' } },
    slack: { type: 'http', url: 'https://mcp.slack.com/mcp' },
  };
  // fx's older key, as Vercel Desktop 1.0 and `fx` before mcpServers wrote it.
  const fxOld = {
    old: { type: 'local', command: ['/usr/bin/true'], enabled: true },
  };
  const kitIn = (container: 'mcp' | 'mcpServers') =>
    container === 'mcp'
      ? {
          type: 'http',
          url: MCP_URL,
          enabled: true,
          headers: { 'x-api-key': tokenOf('fx') },
        }
      : { type: 'http', url: MCP_URL, headers: { 'x-api-key': tokenOf('fx') } };

  it('mcpServers: kit goes beside the others and no "mcp" appears', async () => {
    const before = pretty({ theme: 'dark', mcpServers: fxServers });
    const path = await seed('fx', before);
    await add('fx');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      theme: 'dark',
      mcpServers: { ...fxServers, kit: kitIn('mcpServers') },
    });
    await remove('fx');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('mcp: kit goes beside the others and no "mcpServers" appears', async () => {
    const before = pretty({ mcp: fxOld });
    const path = await seed('fx', before);
    await add('fx');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { ...fxOld, kit: kitIn('mcp') },
    });
    await remove('fx');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('an empty file or one with neither key gets mcpServers, as fx mcp add does', async () => {
    for (const before of ['{}\n', pretty({ theme: 'dark' })]) {
      const path = await seed('fx', before);
      await add('fx');
      expect(Object.keys(JSON.parse(await readFile(path, 'utf8')))).toEqual([
        ...Object.keys(JSON.parse(before)),
        'mcpServers',
      ]);
      await remove('fx');
      expect(await readFile(path, 'utf8')).toBe(before);
    }
  });

  it('both keys, with other servers under "mcp": writes where fx reads and says the rest stay off', async () => {
    const before = pretty({
      mcpServers: { ...fxServers, kit: { command: '/stale' } },
      mcp: fxOld,
    });
    const path = await seed('fx', before);
    const result = planned(
      proxyMcpFileChanges('fx', { home, baseUrl: BASE, token: tokenOf('fx') })
    );
    const [change] = await planChanges(result.changes);
    expect(change.notes).toEqual([
      expect.stringMatching(/stay off until the two are merged/),
    ]);
    expect(change.notes?.join('')).not.toContain('vgl_');
    await run(result);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcpServers: fxServers,
      mcp: { ...fxOld, kit: kitIn('mcp') },
    });
    await remove('fx');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcpServers: fxServers,
      mcp: fxOld,
    });
  });

  it('both keys, with only 1.0\'s kit under "mcp": kit moves to mcpServers and "mcp" goes', async () => {
    const path = await seed(
      'fx',
      pretty({
        mcpServers: fxServers,
        mcp: {
          kit: {
            type: 'local',
            command: [KIT, ...bridgeArgs('fx')],
            enabled: true,
          },
        },
      })
    );
    const result = planned(
      proxyMcpFileChanges('fx', { home, baseUrl: BASE, token: tokenOf('fx') })
    );
    const [change] = await planChanges(result.changes);
    expect(change.notes).toEqual([
      expect.stringMatching(/reads the servers under "mcpServers" again/),
    ]);
    await run(result);
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcpServers: { ...fxServers, kit: kitIn('mcpServers') },
    });
    await remove('fx');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcpServers: fxServers,
    });
  });

  it('both keys and an empty "mcp": removing kit takes the empty "mcp" out too', async () => {
    const path = await seed(
      'fx',
      pretty({
        mcpServers: { ...fxServers, kit: kitIn('mcpServers') },
        mcp: {},
      })
    );
    await remove('fx');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcpServers: fxServers,
    });
  });

  it('removing an absent server does not activate a shadowed map', async () => {
    const before = pretty({ mcp: {}, mcpServers: fxServers });
    const path = await seed('fx', before);
    await remove('fx');
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});

describe('OpenCode keeps the shape the file already uses', () => {
  const kitV1 = {
    type: 'remote',
    url: MCP_URL,
    enabled: true,
    headers: { Authorization: `Bearer ${tokenOf('opencode')}` },
    oauth: false,
  };
  const kitV2 = {
    type: 'remote',
    url: MCP_URL,
    headers: { Authorization: `Bearer ${tokenOf('opencode')}` },
    oauth: false,
  };
  const other = { type: 'remote', url: 'https://mcp.example.com/mcp' };

  it('finds a native kit entry beside a server named command', async () => {
    const command = { type: 'local', command: ['docs'] };
    const path = await seed(
      'opencode',
      pretty({ mcp: { servers: { command, kit: kitV2 } } })
    );
    await remove('opencode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { servers: { command } },
    });
  });

  it('mcp.<name> (OpenCode 1, still read by 2): kit goes beside the others in that shape', async () => {
    const before =
      '{\n  // mine\n  "mcp": {\n    "other": {\n      "type": "remote",\n      "url": "https://mcp.example.com/mcp",\n      "enabled": true\n    }\n  }\n}\n';
    const path = await seed('opencode', before);
    await add('opencode');
    const text = await readFile(path, 'utf8');
    expect(text).toContain('// mine');
    expect(JSON.parse(text.replace('// mine', ''))).toEqual({
      mcp: { other: { ...other, enabled: true }, kit: kitV1 },
    });
    await remove('opencode');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('mcp.servers (OpenCode 2): kit goes under servers, without "enabled"', async () => {
    const before = pretty({ mcp: { servers: { other } } });
    const path = await seed('opencode', before);
    await add('opencode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { servers: { other, kit: kitV2 } },
    });
    await remove('opencode');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it("mcp.servers with 1.0's kit still under mcp: one kit, under servers", async () => {
    const path = await seed(
      'opencode',
      pretty({
        mcp: {
          servers: { other },
          kit: {
            type: 'local',
            command: [KIT, ...bridgeArgs('opencode')],
            enabled: true,
          },
        },
      })
    );
    await add('opencode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { servers: { other, kit: kitV2 } },
    });
    await remove('opencode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { servers: { other } },
    });
  });

  it('a V1 server called "servers" is a server, not the container', async () => {
    const path = await seed(
      'opencode',
      pretty({ mcp: { servers: { ...other, enabled: true } } })
    );
    await add('opencode');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
      mcp: { servers: { ...other, enabled: true }, kit: kitV1 },
    });
  });

  it("writes to opencode.jsonc when that is the person's file", async () => {
    const dir = join(home, '.config', 'opencode');
    await mkdir(dir, { recursive: true });
    const before = '{\n  // mine\n  "theme": "dark"\n}\n';
    await writeFile(join(dir, 'opencode.jsonc'), before);
    expect(pathOf('opencode')).toBe(join(dir, 'opencode.jsonc'));
    await add('opencode');
    await expect(stat(join(dir, 'opencode.json'))).rejects.toThrow();
    await remove('opencode');
    expect(await readFile(join(dir, 'opencode.jsonc'), 'utf8')).toBe(before);
  });
});

describe('removing the entry', () => {
  it('gives back the file as it was before the entry was added', async () => {
    const seeds: Record<string, string> = {
      'claude-code':
        '{\n  "numStartups": 3,\n  "mcpServers": {\n    "other": {\n      "command": "o"\n    }\n  }\n}\n',
      codex: 'model = "gpt-5"\n\n[mcp_servers.other]\ncommand = "o"\n',
      opencode: '{\n  // mine\n  "theme": "dark"\n}\n',
      fx: '{\n  "mcp": {\n    "other": {\n      "type": "local",\n      "command": [\n        "o"\n      ],\n      "enabled": true\n    }\n  }\n}\n',
    };
    for (const [clientId, before] of Object.entries(seeds)) {
      const path = await seed(clientId, before);
      await add(clientId);
      expect(await readFile(path, 'utf8')).not.toBe(before);
      await remove(clientId);
      expect(await readFile(path, 'utf8')).toBe(before);
    }
  });

  it("takes out 1.0's stdio entry too, and its Codex markers", async () => {
    const path = await seed(
      'codex',
      [
        'model = "gpt-5"',
        '',
        '# >>> kit-mcp >>>',
        '[mcp_servers.kit]',
        `command = "${KIT}"`,
        '# <<< kit-mcp <<<',
        '',
      ].join('\n')
    );
    await remove('codex');
    expect(await readFile(path, 'utf8')).toBe('model = "gpt-5"\n');
  });

  it('creates no file just to remove from it', async () => {
    const { changes } = planned(removeProxyMcpFileChanges('cursor', { home }));
    const [change] = await planChanges(changes);
    expect(change.status).toBe('unchanged');
  });
});

describe('clients it does not write for', () => {
  it("Claude Desktop: adding without AI Gateway Local's program is skipped, with the reason", () => {
    const added = proxyMcpFileChanges('claude-desktop', {
      home,
      baseUrl: BASE,
      token: tokenOf('claude-desktop'),
    });
    expect(added).toMatchObject({
      status: 'skipped',
      reason: 'no-binary',
      displayName: 'Claude Desktop',
    });
    for (const binary of ['ai-gateway-local', '/usr/bin/kit', `${BINARY}\n`]) {
      expect(() =>
        proxyMcpFileChanges('claude-desktop', { home, baseUrl: BASE, binary })
      ).toThrow(/absolute path of its installed ai-gateway-local/);
    }
  });

  it("Claude Desktop: removing takes out Desktop 1.0's stdio kit, and no other kit", async () => {
    const others = { other: { command: '/usr/bin/true', args: [] } };
    const desktop = {
      command: KIT,
      args: [...bridgeArgs('claude-desktop'), '--gateway'],
    };
    const path = await seed(
      'claude-desktop',
      pretty({ mcpServers: { ...others, kit: desktop } })
    );
    await run(removeProxyMcpFileChanges('claude-desktop', { home }));
    expect(await readFile(path, 'utf8')).toBe(pretty({ mcpServers: others }));

    const mine = pretty({
      mcpServers: { kit: { command: '/opt/my/kit', args: ['serve'] } },
    });
    await writeFile(path, mine);
    const [change] = await planChanges(
      planned(removeProxyMcpFileChanges('claude-desktop', { home })).changes
    );
    expect(change.status).toBe('unchanged');
  });

  it('an unknown client and a client without a token are reported, not guessed', () => {
    expect(
      proxyMcpFileChanges('zed', { home, baseUrl: BASE, token: tokenOf('zed') })
    ).toMatchObject({ status: 'skipped', reason: 'unknown-client' });
    expect(proxyMcpFileChanges('codex', { home, baseUrl: BASE })).toMatchObject(
      { status: 'skipped', reason: 'no-token' }
    );
  });
});

describe('planProxyMcp', () => {
  it('plans the rest when one token fails, is missing or is not a local token for that agent', async () => {
    const asked: string[] = [];
    const results = await planProxyMcp(
      [
        'claude-code',
        'claude-desktop',
        'codex',
        'cursor',
        'fx',
        'opencode',
        'vscode',
      ],
      {
        baseUrl: async () => BASE,
        tokenFor: async agent => {
          asked.push(agent);
          if (agent === 'codex') {
            throw new Error(`key file unreadable near ${tokenOf('codex')}`);
          }
          if (agent === 'fx') return undefined;
          // opencode gets claude-code's token.
          if (agent === 'opencode') return tokenOf('claude-code');
          return tokenOf(agent);
        },
      },
      { home }
    );
    // Cursor and VS Code aren't offered the entry, so their tokens aren't asked for.
    expect(asked).toEqual(['claude-code', 'codex', 'fx', 'opencode']);
    expect(
      results.map(r => (r.status === 'skipped' ? r.reason : r.status))
    ).toEqual([
      'planned',
      // A bridge needs AI Gateway Local's program, which wasn't passed, and no token.
      'no-binary',
      'token-unavailable',
      'not-offered',
      'no-token',
      'bad-token',
      'not-offered',
    ]);
    const shown = JSON.stringify(results.filter(r => r.status === 'skipped'));
    expect(shown).not.toContain('vgl_');
    expect(shown).not.toContain('vck_');
    expect(shown).not.toContain('unreadable');
  });

  it('fails on a bad base URL before asking for any token', async () => {
    const tokenFor = vi.fn(async (agent: string) => tokenOf(agent));
    await expect(
      planProxyMcp(
        ['codex'],
        { baseUrl: async () => 'https://example.com', tokenFor },
        { home }
      )
    ).rejects.toThrow(/on this machine/);
    expect(tokenFor).not.toHaveBeenCalled();
  });
});

describe('the token stays in the config file', () => {
  it('never appears in notes, messages, receipts or masked diffs', async () => {
    for (const clientId of proxyMcpClientIds()) {
      const token = tokenOf(clientId);
      const result = planned(
        proxyMcpFileChanges(clientId, {
          home,
          baseUrl: BASE,
          token,
          binary: BINARY,
        })
      );
      const plan = await planChanges(result.changes);
      const { receipt } = await applySetupPlan({
        changes: plan,
        notes: result.notes,
        envExports: [],
        migrations: [],
      });
      const shown = JSON.stringify({
        notes: result.notes,
        labels: plan.map(c => [c.label, c.status, c.path, c.error, c.notes]),
        receipt,
      });
      expect(shown).not.toContain(token);
      const diff = renderDiff(plan[0].current ?? '', plan[0].next ?? '', {
        secrets: mcpSecrets(plan),
        context: 99,
      });
      expect(diff).toContain('kit');
      expect(diff).not.toContain(token);
      expect(diff).not.toContain(token.slice(4, -4));
    }
  });

  it('is not quoted when it is refused', () => {
    for (const token of ['vck_RealGatewayKey123456789', 'vgl_codex_a\nb: c']) {
      let message = '';
      try {
        proxyMcpFileChanges('codex', { home, baseUrl: BASE, token });
      } catch (err) {
        message = String((err as Error).message);
      }
      expect(message).toMatch(/not an AI Gateway Local token/);
      expect(message).not.toContain(token);
      expect(message).not.toContain('RealGatewayKey');
    }
  });
});

describe('the base URL is the proxy root', () => {
  it("refuses a route under it, such as an agent's model route", () => {
    for (const url of [
      'http://127.0.0.1:7384/claude-code',
      'http://127.0.0.1:7384/mcp',
      'http://127.0.0.1:7384/mcp/',
      'http://[::1]:7384',
    ]) {
      expect(() => proxyMcpUrl(url)).toThrow(ProxyMcpInputError);
    }
    expect(() => proxyMcpUrl('http://127.0.0.1:7384/claude-code')).toThrow(
      /proxy's root/
    );
  });
});

describe("the token names the entry's agent", () => {
  it('refuses a token for another agent, and the wrong shape, without quoting it', () => {
    for (const token of [
      tokenOf('claude-code'),
      'vgl_codex_short',
      `vgl_Codex_${'a'.repeat(32)}`,
      `${tokenOf('codex')}.x`,
    ]) {
      let message = '';
      try {
        proxyMcpFileChanges('codex', { home, baseUrl: BASE, token });
      } catch (err) {
        expect(err).toBeInstanceOf(ProxyMcpInputError);
        message = (err as Error).message;
      }
      expect(message).not.toBe('');
      expect(message).not.toContain(token);
      expect(message).not.toContain(token.slice(4, -4));
    }
  });

  it('takes a longer MAC, in case the proxy lengthens it', () => {
    expect(
      proxyMcpFileChanges('codex', {
        home,
        baseUrl: BASE,
        token: `${tokenOf('codex')}AbCd_-`,
      }).status
    ).toBe('planned');
  });

  it('takes a token for an agent named outright', () => {
    expect(
      proxyMcpFileChanges('codex', {
        home,
        baseUrl: BASE,
        token: tokenOf('codex-desktop'),
        agent: 'codex-desktop',
      }).status
    ).toBe('planned');
  });
});

describe('fx never leaves a file it could read unreadable', () => {
  const kit = (container: 'mcp' | 'mcpServers') =>
    container === 'mcp'
      ? {
          type: 'http',
          url: MCP_URL,
          enabled: true,
          headers: { 'x-api-key': tokenOf('fx') },
        }
      : { type: 'http', url: MCP_URL, headers: { 'x-api-key': tokenOf('fx') } };
  const plannedFx = async (before: unknown, removing: boolean) => {
    const path = await seed('fx', pretty(before));
    const result = removing
      ? removeProxyMcpFileChanges('fx', { home })
      : proxyMcpFileChanges('fx', {
          home,
          baseUrl: BASE,
          token: tokenOf('fx'),
        });
    const [change] = await planChanges(planned(result).changes);
    return { path, change };
  };

  it('an empty non-object "mcpServers" goes, so removing the last server in "mcp" leaves {}', async () => {
    for (const junk of [null, false, '', []]) {
      const { change } = await plannedFx(
        { mcp: { kit: kit('mcp') }, mcpServers: junk },
        true
      );
      expect(JSON.parse(change.next!)).toEqual({});
      expect(change.notes).toEqual([
        expect.stringMatching(/empty "mcpServers"/),
      ]);
    }
  });

  it('beside a "mcpServers" that is not an object and not empty, an emptied "mcp" stays', async () => {
    const { change } = await plannedFx(
      { mcp: { kit: kit('mcp') }, mcpServers: 'x' },
      true
    );
    expect(JSON.parse(change.next!)).toEqual({ mcp: {}, mcpServers: 'x' });
    expect(change.notes).toEqual([
      expect.stringMatching(/ignores only while "mcp" is beside it/),
    ]);
  });

  it('a "mcpServers" that is not an object gets kit under a new "mcp", which makes the file readable', async () => {
    const { change } = await plannedFx({ mcpServers: ['a'] }, false);
    expect(JSON.parse(change.next!)).toEqual({
      mcpServers: ['a'],
      mcp: { kit: kit('mcp') },
    });
  });

  it('a removal that changes nothing carries no note', async () => {
    const { change } = await plannedFx(
      { mcp: 'x', mcpServers: { other: { command: '/o' } } },
      true
    );
    expect(change.status).toBe('unchanged');
    expect(change.notes).toBeUndefined();
  });

  it('a removal beside both keys says what it changed, not what it wrote', async () => {
    const { change } = await plannedFx(
      {
        mcpServers: { other: { command: '/o' } },
        mcp: { kit: kit('mcp'), old: { command: '/p' } },
      },
      true
    );
    expect(JSON.parse(change.next!).mcp).toEqual({ old: { command: '/p' } });
    expect(change.notes).toEqual([
      expect.stringMatching(/setup changed "mcp"/),
    ]);
    expect(change.notes?.join('')).not.toMatch(/went/);
  });
});

describe('fx decides over every server in the change', () => {
  const server = (name: string): McpServer => ({
    name,
    transport: 'http',
    url: `https://${name}.example.com/mcp`,
  });
  const x = { type: 'http', url: 'https://x.example.com/mcp' };
  const old = (name: string) => ({
    type: 'http',
    url: `https://${name}.example.com/old`,
    enabled: true,
  });

  async function planFx(
    before: string,
    servers: McpServer[],
    remove: string[] = []
  ) {
    const path = await seed('fx', before);
    const { changes } = mcpFileChanges([getMcpClientById('fx')!], {
      home,
      servers,
      remove,
    });
    const [change] = await planChanges(changes);
    return { path, change };
  }

  it('two servers into an "mcp" that also holds another: both go there, "mcp" stays, and the note says the rest stay off', async () => {
    const { change } = await planFx(
      pretty({
        mcpServers: { x },
        mcp: { a: old('a'), b: old('b'), c: old('c') },
      }),
      [server('a'), server('b')]
    );
    const next = JSON.parse(change.next!);
    expect(Object.keys(next.mcp).sort()).toEqual(['a', 'b', 'c']);
    expect(next.mcpServers).toEqual({ x });
    expect(change.notes).toEqual([expect.stringMatching(/stay off/)]);
  });

  it('two servers that are all "mcp" holds: "mcp" goes, both land in mcpServers, and the note says so', async () => {
    const { change } = await planFx(
      pretty({ mcpServers: { x }, mcp: { a: old('a'), b: old('b') } }),
      [server('a'), server('b')]
    );
    const next = JSON.parse(change.next!);
    expect(next).not.toHaveProperty('mcp');
    expect(Object.keys(next.mcpServers)).toEqual(['x', 'a', 'b']);
    expect(change.notes).toEqual([
      expect.stringMatching(/"mcp" goes and fx reads/),
    ]);
  });

  it('an empty non-object "mcp" (null, false, "", []) goes, since fx reads no server while it is there', async () => {
    for (const junk of [null, false, '', []]) {
      const { change } = await planFx(
        pretty({ mcpServers: { x }, mcp: junk }),
        [server('kit')]
      );
      const next = JSON.parse(change.next!);
      expect(next).toEqual({
        mcpServers: { x, kit: { type: 'http', url: server('kit').url } },
      });
      expect(change.notes).toEqual([expect.stringMatching(/empty "mcp"/)]);
    }
  });

  it('a non-object "mcp" with something in it stays: kit goes under mcpServers and the note says fx reads nothing until it is fixed', async () => {
    for (const junk of ['servers', ['a'], 3, true]) {
      const { change } = await planFx(
        pretty({ mcpServers: { x }, mcp: junk }),
        [server('kit')]
      );
      const next = JSON.parse(change.next!);
      expect(next.mcp).toEqual(junk);
      expect(Object.keys(next.mcpServers)).toEqual(['x', 'kit']);
      expect(change.notes).toEqual([
        expect.stringMatching(/reads no server from the file/),
      ]);
    }
  });

  it("a comment in fx's file is an error, and nothing is written (fx reads plain JSON)", async () => {
    const before = '{\n  // mine\n  "mcpServers": {}\n}\n';
    const { path, change } = await planFx(before, [server('kit')]);
    expect(change.status).toBe('error');
    expect(await readFile(path, 'utf8')).toBe(before);
  });
});

describe('emptied containers', () => {
  it('one that still holds a comment stays, with the comment', async () => {
    const before = '{\n  "mcp": {\n    // my servers\n  }\n}\n';
    const path = await seed('opencode', before);
    await add('opencode');
    await remove('opencode');
    const after = await readFile(path, 'utf8');
    expect(after).toContain('// my servers');
    expect(parseJsonc(after)).toEqual({ mcp: {} });
  });

  it('one left with nothing in it goes, so a file without one comes back as it was', async () => {
    const before = pretty({ theme: 'dark' });
    const path = await seed('claude-code', before);
    await add('claude-code');
    await remove('claude-code');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('an empty one the removal did not touch stays', async () => {
    const before = pretty({ mcpServers: {} });
    const path = await seed('claude-code', before);
    await remove('claude-code');
    expect(await readFile(path, 'utf8')).toBe(before);
  });

  it('an empty one that was there before an add goes with the removal (a plan has no memory of it; a receipt does)', async () => {
    const before = pretty({ mcpServers: {} });
    const path = await seed('claude-code', before);
    await add('claude-code');
    await remove('claude-code');
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({});
  });
});

describe('OpenCode with both opencode.json and opencode.jsonc', () => {
  const dir = () => join(home, '.config', 'opencode');
  const json = () => join(dir(), 'opencode.json');
  const jsonc = () => join(dir(), 'opencode.jsonc');

  it('an add into opencode.json takes kit out of opencode.jsonc, where it would win', async () => {
    await mkdir(dir(), { recursive: true });
    await writeFile(json(), pretty({ theme: 'dark' }));
    await writeFile(
      jsonc(),
      '{\n  // mine\n  "mcp": {\n    "kit": { "type": "local", "command": ["/k"], "enabled": true },\n    "other": { "type": "remote", "url": "https://o.example.com/mcp" }\n  }\n}\n'
    );
    await add('opencode');
    expect(JSON.parse(await readFile(json(), 'utf8')).mcp.kit.url).toBe(
      MCP_URL
    );
    const left = parseJsonc(await readFile(jsonc(), 'utf8')) as {
      mcp: Record<string, unknown>;
    };
    expect(Object.keys(left.mcp)).toEqual(['other']);
    expect(await readFile(jsonc(), 'utf8')).toContain('// mine');
  });

  it('a removal looks in both files', async () => {
    await mkdir(dir(), { recursive: true });
    await writeFile(jsonc(), '{\n  // mine\n  "theme": "dark"\n}\n');
    await add('opencode');
    expect(await readFile(jsonc(), 'utf8')).toContain(tokenOf('opencode'));
    // Something else creates opencode.json later.
    await writeFile(json(), pretty({ provider: {} }));
    expect(pathOf('opencode')).toBe(json());
    await remove('opencode');
    expect(await readFile(jsonc(), 'utf8')).toBe(
      '{\n  // mine\n  "theme": "dark"\n}\n'
    );
    expect(await readFile(json(), 'utf8')).toBe(pretty({ provider: {} }));
  });
});

describe('Pi with pi-mcp-adapter, which reads mcp-adapter.json in place of mcp.json', () => {
  const dir = () => join(home, '.pi', 'agent');
  const own = () => join(dir(), 'mcp.json');
  const adapter = () => join(dir(), 'mcp-adapter.json');
  const install = async () => {
    await mkdir(dir(), { recursive: true });
    await writeFile(
      join(dir(), 'settings.json'),
      pretty({ packages: ['npm:pi-mcp-adapter@3.1.0'] })
    );
  };

  it("an add goes into the adapter's file beside its other servers, and takes kit out of mcp.json", async () => {
    await add('pi');
    expect(await readFile(own(), 'utf8')).toContain(tokenOf('pi'));
    await install();
    await writeFile(
      adapter(),
      pretty({
        settings: { toolPrefix: 'server' },
        mcpServers: { linear: { url: 'https://mcp.linear.app/mcp' } },
      })
    );
    expect(pathOf('pi')).toBe(adapter());
    expect(await proxyMcpStatus('pi', { home })).toEqual({
      status: 'none',
      clientId: 'pi',
    });
    await add('pi');
    expect(JSON.parse(await readFile(adapter(), 'utf8'))).toEqual({
      settings: { toolPrefix: 'server' },
      mcpServers: {
        linear: { url: 'https://mcp.linear.app/mcp' },
        kit: {
          url: MCP_URL,
          headers: { Authorization: `Bearer ${tokenOf('pi')}` },
        },
      },
    });
    expect(JSON.parse(await readFile(own(), 'utf8'))).toEqual({});
    expect(await proxyMcpStatus('pi', { home })).toMatchObject({
      status: 'proxy',
      path: adapter(),
      agent: 'pi',
    });
    if (process.platform !== 'win32') {
      expect((await stat(adapter())).mode & 0o777).toBe(0o600);
    }
  });

  it('a removal looks in both files', async () => {
    await install();
    await add('pi');
    expect(await readFile(adapter(), 'utf8')).toContain(tokenOf('pi'));
    // The adapter is uninstalled later, so Pi reads mcp.json again.
    await writeFile(join(dir(), 'settings.json'), pretty({ packages: [] }));
    expect(pathOf('pi')).toBe(own());
    await remove('pi');
    expect(JSON.parse(await readFile(adapter(), 'utf8'))).toEqual({});
    await expect(readFile(own(), 'utf8')).rejects.toThrow(/ENOENT/);
  });
});

describe('notes about a file reach the plan', () => {
  it("buildSetupPlan's notes carry fx's both-keys note", async () => {
    await seed(
      'fx',
      pretty({
        mcpServers: { x: { type: 'http', url: 'https://x.example.com' } },
        mcp: { old: { type: 'local', command: ['/o'], enabled: true } },
      })
    );
    const result = planned(
      proxyMcpFileChanges('fx', { home, baseUrl: BASE, token: tokenOf('fx') })
    );
    const plan = await buildSetupPlan([], { apiKey: 'vck_1', home }, [], {
      extraChanges: result.changes,
    });
    expect(plan.notes).toEqual([
      expect.objectContaining({
        id: 'fx',
        displayName: 'fx',
        notes: [expect.stringMatching(/stay off/)],
      }),
    ]);
  });
});

describe('previews mask the token without being told it', () => {
  it('no diff of any client shows the token, with no mcpSecrets passed', async () => {
    for (const clientId of proxyMcpClientIds()) {
      const token = tokenOf(clientId);
      const [change] = await planChanges(
        planned(
          proxyMcpFileChanges(clientId, {
            home,
            baseUrl: BASE,
            token,
            binary: BINARY,
          })
        ).changes
      );
      const diff = renderDiff(change.current ?? '', change.next ?? '', {
        context: 99,
      });
      expect(diff).toContain('kit');
      expect(diff).not.toContain(token);
      expect(diff).not.toContain(token.slice(4, -4));
    }
  });

  it('scrubbed text masks a local token too', () => {
    const token = tokenOf('codex');
    expect(scrubSecretText(`url ok, header ${token}`)).not.toContain(
      token.slice(4, -4)
    );
    expect(
      JSON.stringify(scrubSecretValues({ 'x-api-key-ish': token, n: token }))
    ).not.toContain(token.slice(4, -4));
  });
});

describe('every client', () => {
  it('plans no change on a second run', async () => {
    for (const clientId of proxyMcpClientIds()) {
      await add(clientId);
      const changes = await planChanges(
        planned(
          proxyMcpFileChanges(clientId, {
            home,
            baseUrl: BASE,
            token: tokenOf(clientId),
            binary: BINARY,
          })
        ).changes
      );
      expect(changes.map(c => [clientId, c.status])).toEqual(
        changes.map(() => [clientId, 'unchanged'])
      );
    }
  });

  it('reports a malformed file and leaves it as it is', async () => {
    for (const clientId of proxyMcpClientIds()) {
      const before =
        clientId === 'codex' ? '[mcp_servers\n' : '{ "mcpServers": ';
      const path = await seed(clientId, before);
      const [change] = await planChanges(
        planned(
          proxyMcpFileChanges(clientId, {
            home,
            baseUrl: BASE,
            token: tokenOf(clientId),
            binary: BINARY,
          })
        ).changes
      );
      expect([clientId, change.status]).toEqual([clientId, 'error']);
      expect(change.error ?? '').not.toContain('vgl_');
      expect(await readFile(path, 'utf8')).toBe(before);
    }
  });
});
