import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse as parseToml } from 'smol-toml';
import {
  applySetupPlan,
  buildSetupPlan,
  CLAUDE_DESKTOP_PROFILE_ID,
  CLAUDE_DESKTOP_PROFILE_NAME,
  claudeCode,
  claudeDesktop,
  claudeDesktopProxyFiles,
  CODING_AGENTS,
  getMcpClientById,
  mcpSecrets,
  planChanges,
  proxyMcpFileChanges,
  proxyMcpStatus,
  removeProxyMcpFileChanges,
  fx,
  FX_GATEWAY_ENDPOINT_MIN_VERSION,
  FX_PROXY_KEY_FILE,
  fxSupportsGatewayEndpoint,
  fxVersionFromBinary,
  getAgentById,
  mergeJson,
  parseJsonc,
  pi,
  planProxy,
  proxyAgents,
  PROXY_TOKEN_COMMAND,
  PROXY_TOKEN_FILE,
  proxyFiles,
  removeJsonPaths,
  renderDiff,
  revertReceipt,
  type ProxyPlanResult,
  type SetupPlan,
} from '../src';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-proxy-mode-'));
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'PI_CODING_AGENT_DIR',
    'XDG_CONFIG_HOME',
    'AI_GATEWAY_API_KEY',
    'FX_HOME',
  ]) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('SHELL', '/bin/zsh');
  vi.stubEnv('ZDOTDIR', '');
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const ROOT = 'http://127.0.0.1:7396';
/** AI Gateway Local's installed program, as a host passes it (Claude Desktop's credential helper runs it). */
const BINARY =
  '/Users/someone/Library/Application Support/Vercel/ai-gateway-local-alpha/bin/ai-gateway-local';
const MAC = 'bWFkZS11cC10b2tlbi1mb3ItdGVzdHMx';
const tokenOf = (agent: string) => `vgl_${agent}_${MAC}`;
const KEY = 'vck_made_up_key_0123456789abcdef';

async function file(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

function planned(result: ProxyPlanResult) {
  if (result.status !== 'planned') {
    throw new Error(`expected a plan, got ${result.code}`);
  }
  return result;
}

async function plan(agentId: string, token = tokenOf(agentId)) {
  return planned(
    await planProxy(agentId, { home, baseUrl: ROOT, token, binary: BINARY })
  ).plan;
}

/** The plan's next text for one file. */
function next(plan: SetupPlan, path: string): string | null {
  const change = plan.changes.find(c => c.path === path);
  if (!change) throw new Error(`no change for ${path}`);
  return change.next;
}

/** Writes each change's next contents, as a host's move would. */
async function write(plan: SetupPlan) {
  for (const change of plan.changes) {
    if (change.next !== null && change.status !== 'unchanged') {
      await file(change.path, change.next);
    }
  }
}

describe('proxyAgents', () => {
  it('lists the agents a settings-file move can set up', () => {
    expect(proxyAgents().map(agent => agent.id)).toEqual([
      'claude-code',
      ...(process.platform === 'darwin' ? ['claude-desktop'] : []),
      ...(process.platform === 'win32' ? [] : ['codex']),
      'forge',
      ...(process.platform === 'win32' ? [] : ['fx']),
      'kimi',
      'opencode',
      'openhands',
      'pi',
      'zcode',
    ]);
    expect(proxyFiles('cursor', '/h')).toEqual([]);
  });

  it('names its files from the home alone, whatever the environment says', () => {
    vi.stubEnv('CLAUDE_CONFIG_DIR', '/elsewhere/claude');
    vi.stubEnv('CODEX_HOME', '/elsewhere/codex');
    vi.stubEnv('PI_CODING_AGENT_DIR', '/elsewhere/pi');
    vi.stubEnv('XDG_CONFIG_HOME', '/elsewhere/config');
    vi.stubEnv('KIMI_SHARE_DIR', '/elsewhere/kimi');
    vi.stubEnv('OPENHANDS_PERSISTENCE_DIR', '/elsewhere/openhands');
    vi.stubEnv('FX_HOME', '/elsewhere/fx');
    const byAgent = {
      'claude-code': ['.claude/settings.json'],
      codex: ['.codex/config.toml', `.codex/${PROXY_TOKEN_FILE}`],
      opencode: [
        '.config/opencode/opencode.json',
        '.config/opencode/opencode.jsonc',
      ],
      pi: ['.pi/agent/auth.json', '.pi/agent/models.json'],
      forge: ['.forge/.forge.toml', '.forge/.credentials.json'],
      kimi: ['.kimi/config.toml'],
      openhands: ['.openhands/agent_settings.json'],
      zcode: ['.zcode/v2/config.json'],
      fx: ['.fx/settings.json', `.fx/${FX_PROXY_KEY_FILE}`],
      'claude-desktop': [
        'Library/Application Support/Claude-3p/claude_desktop_config.json',
        'Library/Application Support/Claude-3p/configLibrary/_meta.json',
        'Library/Application Support/Claude-3p/configLibrary/956e832c-d02f-44e8-86b8-55b9f70cbfb8.json',
      ],
    };
    for (const [id, files] of Object.entries(byAgent)) {
      expect(proxyFiles(id, home)).toEqual(files.map(path => join(home, path)));
    }
  });

  it('does not offer or plan Codex on native Windows', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', {
        ...descriptor,
        value: 'win32',
      });
      expect(proxyAgents().map(agent => agent.id)).not.toContain('codex');
      expect(
        await planProxy('codex', {
          home,
          baseUrl: ROOT,
          token: tokenOf('codex'),
        })
      ).toMatchObject({
        status: 'refused',
        code: 'platform-unsupported',
      });
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });
});

/** Claude Desktop's proxy mode is macOS-only: `body` runs as on macOS for it, wherever the tests run. */
async function asMacFor<T>(id: string, body: () => Promise<T>): Promise<T> {
  if (id !== 'claude-desktop' || process.platform === 'darwin') return body();
  const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
  Object.defineProperty(process, 'platform', {
    ...descriptor,
    value: 'darwin',
  });
  try {
    return await body();
  } finally {
    Object.defineProperty(process, 'platform', descriptor);
  }
}

describe('every proxy agent', () => {
  // Claude Desktop's is macOS-only: its cases run as on macOS wherever the tests run (asMacFor).
  const ids = [
    ...new Set([...proxyAgents().map(agent => agent.id), 'claude-desktop']),
  ];

  it.each(
    ids
  )('%s refuses a base URL that is not the proxy root, without quoting it', async id =>
    asMacFor(id, async () => {
      for (const baseUrl of [
        'https://ai-gateway.vercel.sh',
        'http://10.0.0.2:7384',
        `${ROOT}/claude-code`,
        'http://user:secret-password@127.0.0.1:7384',
        'not a url',
      ]) {
        const result = await planProxy(id, {
          home,
          baseUrl,
          token: tokenOf(id),
          binary: BINARY,
        });
        expect(result).toMatchObject({
          status: 'refused',
          code: 'bad-base-url',
        });
        if (result.status === 'refused') {
          expect(result.message).not.toContain('secret-password');
          expect(result.message).not.toContain('10.0.0.2');
        }
      }
    }));

  it.each(
    ids
  )('%s refuses a token that is not its own, without quoting it', async id =>
    asMacFor(id, async () => {
      for (const token of [KEY, tokenOf('someone-else'), `vgl_${id}_short`]) {
        const result = await planProxy(id, {
          home,
          baseUrl: ROOT,
          token,
          binary: BINARY,
        });
        expect(result).toMatchObject({ status: 'refused', code: 'bad-token' });
        if (result.status === 'refused') {
          expect(result.message).not.toContain(token);
        }
      }
    }));

  it.each(
    ids
  )('%s writes only its files, exports nothing, keeps the token owner-only and out of every word', async id =>
    asMacFor(id, async () => {
      const token = tokenOf(id);
      const result = planned(
        await planProxy(id, { home, baseUrl: ROOT, token, binary: BINARY })
      );
      const { plan } = result;
      expect(result.files).toEqual(proxyFiles(id, home));
      expect(plan.envExports).toEqual([]);
      expect(plan.shellRcPath).toBeUndefined();
      expect(plan.changes.some(c => c.status === 'create')).toBe(true);
      for (const change of plan.changes) {
        expect(result.files).toContain(change.path);
        expect(change.kinds).toEqual(['gateway']);
        if (change.next?.includes(token)) expect(change.mode).toBe(0o600);
        expect(change.error ?? '').not.toContain(token);
        if (change.next !== null) {
          expect(
            renderDiff(change.current ?? '', change.next, { secrets: [token] })
          ).not.toContain(token);
          // Even without being told the token, a diff masks it.
          expect(renderDiff(change.current ?? '', change.next)).not.toContain(
            MAC
          );
        }
      }
      expect(JSON.stringify(plan.notes)).not.toContain(token);
      // Claude Desktop's credential helper prints the token when asked: no file holds it.
      expect(plan.changes.some(c => c.next?.includes(token))).toBe(
        id !== 'claude-desktop'
      );

      // Moved, and planned again: nothing left to change.
      await write(plan);
      const again = planned(
        await planProxy(id, { home, baseUrl: ROOT, token, binary: BINARY })
      );
      expect(again.plan.changes.map(c => c.status)).toEqual(
        again.plan.changes.map(() => 'unchanged')
      );
    }));

  it.each(
    ids
  )('%s reads its own endpoint back, and not an MCP URL at the proxy', async id =>
    asMacFor(id, async () => {
      const agent = getAgentById(id);
      const proxy = agent?.proxy;
      if (!proxy) throw new Error('no proxy');
      const files = proxy.files(home);
      const parse = (path: string, text: string | null) =>
        text === null || !text.trim()
          ? undefined
          : path.endsWith('.toml')
            ? parseToml(text)
            : /\.jsonc?$/.test(path)
              ? parseJsonc(text)
              : undefined;
      // Only the kit MCP entry at the proxy: not on the proxy.
      const mcpOnly = files.map((path, i) =>
        i === 0
          ? path.endsWith('.toml')
            ? parseToml(
                '[mcp_servers.kit]\nurl = "http://127.0.0.1:7396/mcp"\n'
              )
            : {
                mcp: { kit: { url: `${ROOT}/mcp` } },
                mcpServers: { kit: { url: `${ROOT}/mcp` } },
              }
          : undefined
      );
      expect(proxy.endpoint(mcpOnly)).toBeUndefined();
      const moved = await plan(id);
      const docs = files.map(path => {
        const change = moved.changes.find(c => c.path === path);
        return parse(path, change?.next ?? null);
      });
      expect(proxy.endpoint(docs)).toBe(`${ROOT}${proxy.route}`);
    }));
});

// What Vercel Desktop's hand-written specs produced before proxy mode (its packages/core/src/move.ts), for the
// same input: the proxy plans must match them byte for byte, so moved files look the same and old records restore.
// Codex no longer matches: its token is now printed by an `auth` command, so Codex fetches the model catalog (see
// PROXY_TOKEN_COMMAND); its cases check the parsed result instead.
const desktop = {
  async claudeCode(home: string, token: string) {
    const settings = join(home, '.claude', 'settings.json');
    const plan = await buildSetupPlan(
      [claudeCode],
      {
        apiKey: token,
        home,
        baseUrlOverride: `${ROOT}/claude-code`,
        useKeychain: false,
        overrides: { 'claude-code': settings },
      },
      [],
      {
        extraChanges: [
          {
            path: settings,
            label: 'Claude Code settings',
            format: 'json',
            owner: 'Claude Code',
            ownerIds: ['claude-code'],
            transform: current => removeJsonPaths(current, [['apiKeyHelper']]),
          },
        ],
      }
    );
    return plan.changes.map(c => [c.path, c.next, c.mode]);
  },
  async pi(home: string, token: string) {
    const auth = join(home, '.pi', 'agent', 'auth.json');
    const models = join(home, '.pi', 'agent', 'models.json');
    const plan = await buildSetupPlan(
      [pi],
      { apiKey: token, home, useKeychain: false, overrides: { pi: auth } },
      [],
      {
        extraChanges: [
          {
            path: models,
            label: 'Pi models',
            format: 'json',
            owner: 'Pi',
            ownerIds: ['pi'],
            transform: text => {
              const merged = mergeJson(text, {
                providers: { 'vercel-ai-gateway': { baseUrl: ROOT } },
              });
              const stale = [['providers', 'vercel-ai-gateway', 'apiKey']];
              return removeJsonPaths(merged, stale) ?? merged;
            },
          },
        ],
      }
    );
    return plan.changes.map(c => [c.path, c.next, c.mode]);
  },
};

const ours = async (id: string) =>
  (await plan(id)).changes.map(c => [c.path, c.next, c.mode]);

// The files and their bytes are the guarantee; the order of a plan's changes isn't (Pi's key mode lists models.json
// first, so the reference built from it does too).
const byPath = (rows: unknown[][]) =>
  [...rows].sort((a, b) => String(a[0]).localeCompare(String(b[0])));

describe('Claude Code, Codex and Pi, as Desktop moved them', () => {
  const helper = '/Users/someone/bin/print-my-key.sh';

  it.each([
    ['no file', null],
    ['an empty file', ''],
    [
      'a 1.0 key setup',
      `{\n  "env": {\n    "ANTHROPIC_BASE_URL": "https://ai-gateway.vercel.sh",\n    "ANTHROPIC_AUTH_TOKEN": "${KEY}",\n    "ANTHROPIC_API_KEY": ""\n  },\n  "theme": "dark",\n  "model": "opus"\n}\n`,
    ],
    [
      "a person's own apiKeyHelper",
      `{\n  "apiKeyHelper": "${helper}",\n  "theme": "dark"\n}\n`,
    ],
    [
      'the CLI keychain helper',
      `{"apiKeyHelper":"security find-generic-password -s vercel-ai-gateway -w","env":{"ANTHROPIC_AUTH_TOKEN":"${KEY}"}}`,
    ],
  ])('Claude Code from %s', async (_name, before) => {
    const settings = join(home, '.claude', 'settings.json');
    if (before !== null) await file(settings, before);
    const token = tokenOf('claude-code');
    expect(await ours('claude-code')).toEqual(
      await desktop.claudeCode(home, token)
    );
    const text = next(await plan('claude-code'), settings) ?? '';
    expect(JSON.parse(text).apiKeyHelper).toBeUndefined();
    expect(JSON.parse(text).env).toMatchObject({
      ANTHROPIC_BASE_URL: `${ROOT}/claude-code`,
      ANTHROPIC_AUTH_TOKEN: token,
      ANTHROPIC_API_KEY: '',
    });
  });

  it('Claude Code: the moved file, literally', async () => {
    const settings = join(home, '.claude', 'settings.json');
    await file(
      settings,
      `{\n  "apiKeyHelper": "${helper}",\n  "theme": "dark"\n}\n`
    );
    expect(next(await plan('claude-code'), settings)).toBe(
      `{\n  "theme": "dark",\n  "env": {\n    "ANTHROPIC_BASE_URL": "${ROOT}/claude-code",\n    "ANTHROPIC_API_KEY": "",\n    "CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY": "1",\n    "ENABLE_TOOL_SEARCH": "true",\n    "ANTHROPIC_AUTH_TOKEN": "${tokenOf('claude-code')}"\n  }\n}\n`
    );
  });

  it.each([
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_VERTEX',
    'CLAUDE_CODE_USE_FOUNDRY',
  ])('Claude Code on %s is refused, naming it', async name => {
    await file(
      join(home, '.claude', 'settings.json'),
      `{"env":{"${name}":"1"}}\n`
    );
    const result = await planProxy('claude-code', {
      home,
      baseUrl: ROOT,
      token: tokenOf('claude-code'),
    });
    expect(result).toMatchObject({ status: 'refused', code: 'cloud-provider' });
    if (result.status === 'refused') expect(result.message).toContain(name);
  });

  it('Claude Code with a cloud variable turned off is moved', async () => {
    await file(
      join(home, '.claude', 'settings.json'),
      '{"env":{"CLAUDE_CODE_USE_BEDROCK":"0","CLAUDE_CODE_USE_VERTEX":""}}\n'
    );
    expect((await plan('claude-code')).changes[0]?.status).toBe('update');
  });

  const codexKey = 'vck_codex_made_up_0123456789abcdef';
  const itCodexMove = it.skipIf(process.platform === 'win32');
  itCodexMove.each([
    ['no file', null],
    ['a model only', 'model = "gpt-5"\n'],
    [
      'a 1.0 setup with env_key',
      `model = "gpt-5"\nmodel_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel"\nbase_url = "https://ai-gateway.vercel.sh/codex/v1"\nenv_key = "AI_GATEWAY_API_KEY"\nexperimental_bearer_token = "${codexKey}"\n`,
    ],
    [
      'an auth command',
      `model_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "https://ai-gateway.vercel.sh/codex/v1"\nwire_api = "responses"\n\n[model_providers.vercel.auth]\ncommand = "/usr/bin/security"\nargs = ["find-generic-password", "-w"]\n`,
    ],
    [
      'a profile that picks the vercel provider',
      'profile = "work"\n\n[profiles.work]\nmodel_provider = "vercel"\n',
    ],
  ])('Codex from %s', async (_name, before) => {
    const config = join(home, '.codex', 'config.toml');
    if (before !== null) await file(config, before);
    const moved = await plan('codex');
    const tokenFile = join(home, '.codex', PROXY_TOKEN_FILE);
    expect(moved.changes.map(c => [c.path, c.mode])).toEqual([
      [config, 0o600],
      [tokenFile, 0o600],
    ]);
    expect(next(moved, tokenFile)).toBe(`${tokenOf('codex')}\n`);
    const text = next(moved, config) ?? '';
    const was = (before ? parseToml(before) : {}) as Record<string, unknown>;
    const now = parseToml(text) as Record<string, unknown> & {
      model_providers: Record<string, Record<string, unknown>>;
    };
    expect(now.model_provider).toBe('vercel');
    expect(now.model_providers.vercel).toEqual({
      name: 'Vercel AI Gateway',
      base_url: `${ROOT}/codex/v1`,
      wire_api: 'responses',
      auth: { command: PROXY_TOKEN_COMMAND, args: [tokenFile] },
    });
    // The token is in its own file, not the config.
    expect(text).not.toContain('vgl_');
    expect(text).not.toContain('env_key');
    expect(text).not.toContain('experimental_bearer_token');
    expect(text).not.toContain(codexKey);
    // Everything else is the person's, as it was.
    for (const key of Object.keys(was))
      if (key !== 'model_providers' && key !== 'model_provider')
        expect(now[key]).toEqual(was[key]);
  });

  itCodexMove(
    'Codex moved by an older version, with the token as experimental_bearer_token, is moved again',
    async () => {
      const config = join(home, '.codex', 'config.toml');
      await file(
        config,
        `model = "gpt-5"\nmodel_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "${ROOT}/codex/v1"\nwire_api = "responses"\nexperimental_bearer_token = "${tokenOf('codex')}"\n`
      );
      const moved = await plan('codex');
      expect(moved.changes[0]?.status).toBe('update');
      const text = next(moved, config) ?? '';
      expect(text).not.toContain('experimental_bearer_token');
      expect(
        (parseToml(text) as { model_providers: { vercel: { auth: unknown } } })
          .model_providers.vercel.auth
      ).toEqual({
        command: PROXY_TOKEN_COMMAND,
        args: [join(home, '.codex', PROXY_TOKEN_FILE)],
      });
    }
  );

  itCodexMove(
    "Codex: none of the person's auth table stays with the move's command",
    async () => {
      const config = join(home, '.codex', 'config.toml');
      await file(
        config,
        `model_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "https://ai-gateway.vercel.sh/codex/v1"\nwire_api = "responses"\n\n[model_providers.vercel.auth]\ncommand = "get-token"\nargs = ["--scope", "codex"]\ntimeout_ms = 5000\nrefresh_interval_ms = 300000\n`
      );
      const text = next(await plan('codex'), config) ?? '';
      expect(
        (parseToml(text) as { model_providers: { vercel: { auth: unknown } } })
          .model_providers.vercel.auth
      ).toEqual({
        command: PROXY_TOKEN_COMMAND,
        args: [join(home, '.codex', PROXY_TOKEN_FILE)],
      });
      expect(text).not.toContain('get-token');
    }
  );

  itCodexMove('Codex: the moved file, literally', async () => {
    const config = join(home, '.codex', 'config.toml');
    await file(config, 'model = "gpt-5"\n');
    expect(next(await plan('codex'), config)).toBe(
      `model = "gpt-5"\nmodel_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "${ROOT}/codex/v1"\nwire_api = "responses"\n[model_providers.vercel.auth]\ncommand = "${PROXY_TOKEN_COMMAND}"\nargs = ["${join(home, '.codex', PROXY_TOKEN_FILE)}"]\n`
    );
  });

  itCodexMove(
    'Codex with a profile that picks its own provider, or a config that does not parse, is refused',
    async () => {
      const config = join(home, '.codex', 'config.toml');
      await file(
        config,
        'profile = "work"\nmodel = "gpt-5"\n\n[profiles.work]\nmodel_provider = "openai"\n'
      );
      const token = tokenOf('codex');
      expect(
        await planProxy('codex', { home, baseUrl: ROOT, token, binary: BINARY })
      ).toMatchObject({
        status: 'refused',
        code: 'profile-provider',
        message: expect.stringContaining('profile picks its own provider'),
      });
      await file(
        config,
        `model = \n[x\nexperimental_bearer_token = "${codexKey}"\n`
      );
      const result = await planProxy('codex', {
        home,
        baseUrl: ROOT,
        token,
        binary: BINARY,
      });
      expect(result).toMatchObject({ status: 'refused', code: 'unreadable' });
      if (result.status === 'refused')
        expect(result.message).not.toContain(codexKey);
    }
  );

  it.each([
    ['no files', null, null],
    [
      'a key of its own',
      '{\n  "anthropic": { "type": "api_key", "key": "sk-ant-made-up-0123456789" }\n}\n',
      null,
    ],
    [
      'a provider with its own apiKey',
      `{"vercel-ai-gateway":{"type":"api_key","key":"${KEY}"}}\n`,
      '{"providers":{"vercel-ai-gateway":{"apiKey":"vck_made_up_0123456789"}}}\n',
    ],
    ['models of its own', null, '{"providers":{}}\n'],
  ])('Pi from %s', async (_name, auth, models) => {
    const dir = join(home, '.pi', 'agent');
    if (auth !== null) await file(join(dir, 'auth.json'), auth);
    if (models !== null) await file(join(dir, 'models.json'), models);
    expect(byPath(await ours('pi'))).toEqual(
      byPath(await desktop.pi(home, tokenOf('pi')))
    );
    const moved = JSON.parse(
      next(await plan('pi'), join(dir, 'models.json')) ?? ''
    );
    expect(moved.providers['vercel-ai-gateway']).toEqual({ baseUrl: ROOT });
  });
});

describe('OpenCode', () => {
  const dir = () => join(home, '.config', 'opencode');
  const json = () => join(dir(), 'opencode.json');
  const jsonc = () => join(dir(), 'opencode.jsonc');
  const token = tokenOf('opencode');
  const endpoint = (docs: unknown[]) =>
    getAgentById('opencode')?.proxy?.endpoint(docs);
  const parsed = (text: string | null | undefined) =>
    text ? parseJsonc(text) : undefined;
  /** Each file's next text, and the endpoint read back from them. */
  async function move() {
    const p = await plan('opencode');
    const written = (path: string) => {
      const change = p.changes.find(c => c.path === path);
      return change && change.status !== 'unchanged' ? change.next : undefined;
    };
    const { readFile } = await import('node:fs/promises');
    const now = async (path: string) =>
      written(path) ?? (await readFile(path, 'utf8').catch(() => null));
    const texts = [await now(json()), await now(jsonc())];
    return { p, written, texts, at: endpoint(texts.map(parsed)) };
  }

  it('with no file, creates opencode.json in V1 shape, owner-only', async () => {
    const { p, written, at } = await move();
    expect(JSON.parse(written(json()) ?? '')).toEqual({
      provider: {
        vercel: { options: { baseURL: `${ROOT}/v1`, apiKey: token } },
      },
    });
    expect(p.changes.find(c => c.path === json())).toMatchObject({
      status: 'create',
      mode: 0o600,
    });
    expect(p.changes.find(c => c.path === jsonc())?.status).toBe('unchanged');
    expect(at).toBe(`${ROOT}/v1`);
    expect(JSON.stringify(p.notes)).toContain('/v1');
    expect(JSON.stringify(p.notes)).toContain('AI_GATEWAY_API_KEY');
  });

  it('replaces a key in opencode.json, keeping the rest and the model choice', async () => {
    await file(
      json(),
      `{\n  "$schema": "https://opencode.ai/config.json",\n  "model": "vercel/anthropic/claude-sonnet-4.5",\n  "provider": {\n    "vercel": {\n      "options": {\n        "apiKey": "${KEY}"\n      }\n    }\n  }\n}\n`
    );
    const { written, at } = await move();
    const moved = JSON.parse(written(json()) ?? '');
    expect(moved.model).toBe('vercel/anthropic/claude-sonnet-4.5');
    expect(moved.provider.vercel.options).toEqual({
      apiKey: token,
      baseURL: `${ROOT}/v1`,
    });
    expect(written(json())).not.toContain(KEY);
    expect(at).toBe(`${ROOT}/v1`);
  });

  it('writes opencode.jsonc when it is the only file, keeping its comments', async () => {
    await file(
      jsonc(),
      `{\n  // mine\n  "theme": "opencode",\n  "provider": {\n    "vercel": {\n      "options": { "apiKey": "${KEY}" }, // the key\n    },\n  },\n}\n`
    );
    const { p, written, at } = await move();
    const text = written(jsonc()) ?? '';
    expect(text).toContain('// mine');
    expect(text).toContain('// the key');
    expect(text).not.toContain(KEY);
    expect(p.changes.find(c => c.path === json())?.status).toBe('unchanged');
    expect(p.changes.find(c => c.path === jsonc())?.mode).toBe(0o600);
    expect(at).toBe(`${ROOT}/v1`);
  });

  it('with both files, writes opencode.json and takes the two settings out of opencode.jsonc', async () => {
    await file(json(), '{"theme":"opencode"}\n');
    await file(
      jsonc(),
      `{\n  // kept\n  "provider": { "vercel": { "options": { "baseURL": "https://ai-gateway.vercel.sh/v3/ai", "apiKey": "${KEY}", "timeout": 5 } } },\n  "providers": { "vercel": { "settings": { "apiKey": "${KEY}" } } }\n}\n`
    );
    const { written, at } = await move();
    const other = written(jsonc()) ?? '';
    expect(other).toContain('// kept');
    expect(other).not.toContain(KEY);
    expect(other).not.toContain('baseURL');
    expect(parseJsonc(other)).toMatchObject({
      provider: { vercel: { options: { timeout: 5 } } },
    });
    expect(JSON.parse(written(json()) ?? '').provider.vercel.options).toEqual({
      baseURL: `${ROOT}/v1`,
      apiKey: token,
    });
    expect(at).toBe(`${ROOT}/v1`);
  });

  it('writes V2 shape where the file has a providers.vercel entry', async () => {
    await file(
      json(),
      `{\n  "providers": {\n    "vercel": {\n      "settings": {\n        "apiKey": "${KEY}"\n      }\n    }\n  }\n}\n`
    );
    const { written, at } = await move();
    const moved = JSON.parse(written(json()) ?? '');
    expect(moved).toEqual({
      providers: {
        vercel: { settings: { apiKey: token, baseURL: `${ROOT}/v1` } },
      },
    });
    expect(at).toBe(`${ROOT}/v1`);
  });

  it('with both shapes in one file, writes V2 and takes the settings out of V1', async () => {
    await file(
      json(),
      JSON.stringify({
        provider: {
          vercel: {
            options: { apiKey: KEY, baseURL: 'https://example.com' },
            models: {},
          },
        },
        providers: { vercel: { settings: {} } },
      })
    );
    const { written, at } = await move();
    const moved = JSON.parse(written(json()) ?? '');
    expect(moved.provider.vercel).toEqual({ options: {}, models: {} });
    expect(moved.providers.vercel.settings).toEqual({
      baseURL: `${ROOT}/v1`,
      apiKey: token,
    });
    expect(at).toBe(`${ROOT}/v1`);
  });

  it('reads the endpoint V2 over V1 and opencode.jsonc over opencode.json', () => {
    const v1 = (url: string) => ({
      provider: { vercel: { options: { baseURL: url } } },
    });
    const v2 = (url: string) => ({
      providers: { vercel: { settings: { baseURL: url } } },
    });
    expect(endpoint([v1('http://a'), v1('http://b')])).toBe('http://b');
    expect(endpoint([v2('http://a'), v1('http://b')])).toBe('http://a');
    expect(
      endpoint([{ ...v1('http://a'), ...v2('http://c') }, undefined])
    ).toBe('http://c');
    expect(endpoint([undefined, undefined])).toBeUndefined();
    expect(
      endpoint([{ provider: { other: { options: { baseURL: 'http://x' } } } }])
    ).toBeUndefined();
  });

  it('leaves key mode as it was', async () => {
    const opencode = getAgentById('opencode');
    if (!opencode) throw new Error('no opencode');
    const keyed = await buildSetupPlan(
      [opencode],
      { apiKey: KEY, home, useKeychain: false },
      []
    );
    expect(JSON.parse(next(keyed, json()) ?? '')).toEqual({
      provider: { vercel: { options: { apiKey: KEY } } },
    });
  });
});

describe('Kimi CLI, OpenHands, ZCode and ForgeCode', () => {
  const GATEWAY = 'https://ai-gateway.vercel.sh/coding-agent/v1';
  const PROXY = `${ROOT}/coding-agent/v1`;

  it('Kimi CLI keeps its models and default model, and changes the base URL and key', async () => {
    const config = join(home, '.kimi', 'config.toml');
    const before = `# mine\ndefault_model = "anthropic/claude-sonnet-4.5"\n\n[providers.vercel-ai-gateway]\ntype = "openai_legacy"\nbase_url = "${GATEWAY}"\napi_key = "${KEY}"\n\n[models."anthropic/claude-sonnet-4.5"]\nprovider = "vercel-ai-gateway"\nmodel = "anthropic/claude-sonnet-4.5"\nmax_context_size = 200000\n`;
    await file(config, before);
    const p = await plan('kimi');
    const text = next(p, config) ?? '';
    expect(text).toBe(
      before.replace(GATEWAY, PROXY).replace(KEY, tokenOf('kimi'))
    );
    expect(JSON.stringify(p.notes)).toContain('OPENAI_API_KEY');
    // A default model on another provider: the move would not take effect, so the gateway's is set up afresh.
    await file(
      config,
      before.replace('provider = "vercel-ai-gateway"', 'provider = "moonshot"')
    );
    const other = parseToml(next(await plan('kimi'), config) ?? '') as {
      default_model: string;
      models: Record<string, { provider: string }>;
    };
    expect(other.models[other.default_model]?.provider).toBe(
      'vercel-ai-gateway'
    );
  });

  it('OpenHands keeps its model, and changes the base URL and key, the condenser too', async () => {
    const path = join(home, '.openhands', 'agent_settings.json');
    const llm = {
      model: 'openai/anthropic/claude-sonnet-4.5',
      api_key: KEY,
      base_url: GATEWAY,
      usage_id: 'agent',
    };
    await file(path, JSON.stringify({ llm, condenser: { llm } }, null, 2));
    const moved = JSON.parse(next(await plan('openhands'), path) ?? '');
    const repointed = {
      ...llm,
      api_key: tokenOf('openhands'),
      base_url: PROXY,
    };
    expect(moved).toEqual({ llm: repointed, condenser: { llm: repointed } });
    // An LLM somewhere else: set up afresh, on the gateway's default model.
    await file(
      path,
      JSON.stringify({ llm: { model: 'gpt-4o', api_key: KEY } })
    );
    const fresh = JSON.parse(next(await plan('openhands'), path) ?? '');
    expect(fresh.llm.model).toMatch(/^openai\//);
    expect(fresh.llm.base_url).toBe(PROXY);
  });

  it('ZCode keeps the gateway entry and its models, and changes the base URL and key', async () => {
    const path = join(home, '.zcode', 'v2', 'config.json');
    const entry = {
      name: 'Mine',
      kind: 'openai-compatible',
      options: { apiKey: KEY, baseURL: GATEWAY, apiKeyRequired: true },
      source: 'custom',
      models: { 'anthropic/claude-sonnet-4.5': {} },
    };
    await file(path, JSON.stringify({ provider: { mine: entry } }, null, 2));
    const p = await plan('zcode');
    expect(JSON.parse(next(p, path) ?? '')).toEqual({
      provider: {
        mine: {
          ...entry,
          options: {
            apiKey: tokenOf('zcode'),
            baseURL: PROXY,
            apiKeyRequired: true,
          },
        },
      },
    });
    expect(JSON.stringify(p.notes)).toContain('Quit ZCode');
  });

  it('ForgeCode keeps its session, drops the shell variable, and changes the base URL and key', async () => {
    const config = join(home, '.forge', '.forge.toml');
    const credentials = join(home, '.forge', '.credentials.json');
    await file(
      config,
      `[[providers]]\nid = "vercel-ai-gateway"\nurl = "${GATEWAY}/chat/completions"\nmodels = "${GATEWAY}/models"\napi_key_vars = "AI_GATEWAY_API_KEY"\nresponse_type = "OpenAI"\nauth_methods = ["api_key"]\n\n[session]\nprovider_id = "vercel-ai-gateway"\nmodel_id = "anthropic/claude-sonnet-4.5"\n`
    );
    await file(
      credentials,
      JSON.stringify([
        { id: 'vercel-ai-gateway', auth_details: { api_key: KEY } },
      ])
    );
    const p = await plan('forge');
    const moved = parseToml(next(p, config) ?? '') as {
      providers: Record<string, unknown>[];
      session: Record<string, unknown>;
    };
    expect(moved.session).toEqual({
      provider_id: 'vercel-ai-gateway',
      model_id: 'anthropic/claude-sonnet-4.5',
    });
    expect(moved.providers[0]).toMatchObject({
      url: `${PROXY}/chat/completions`,
      models: `${PROXY}/models`,
    });
    expect(moved.providers[0]).not.toHaveProperty('api_key_vars');
    expect(JSON.parse(next(p, credentials) ?? '')).toEqual([
      { id: 'vercel-ai-gateway', auth_details: { api_key: tokenOf('forge') } },
    ]);
    expect(p.changes.find(c => c.path === credentials)?.mode).toBe(0o600);
    expect(JSON.stringify(p.notes)).toContain('2.13');
  });

  it.each([
    'kimi',
    'openhands',
    'zcode',
    'forge',
  ])('%s from nothing is key mode with the proxy and the token, and no shell variable', async id => {
    const p = await plan(id);
    for (const change of p.changes) {
      expect(change.next ?? '').not.toContain('ai-gateway.vercel.sh');
      expect(change.next ?? '').not.toContain('AI_GATEWAY_API_KEY');
    }
    expect(p.changes.some(c => c.next?.includes(tokenOf(id)))).toBe(true);
  });
});

describe('fx', () => {
  const settings = () => join(home, '.fx', 'settings.json');
  const keyFile = () => join(home, '.fx', FX_PROXY_KEY_FILE);
  const change = (p: SetupPlan, path: string) => {
    const found = p.changes.find(c => c.path === path);
    if (!found) throw new Error(`no change for ${path}`);
    return found;
  };
  /** As on macOS or Linux, where fx reads a gateway endpoint, wherever the tests run. */
  async function onUnix<T>(body: () => Promise<T>): Promise<T> {
    if (process.platform !== 'win32') return body();
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', {
      ...descriptor,
      value: 'linux',
    });
    try {
      return await body();
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  }
  const move = (baseUrl = ROOT) =>
    onUnix(() => planProxy('fx', { home, baseUrl, token: tokenOf('fx') }));

  it('sets only the endpoint, keeps the rest, credential_source included, and writes the token owner-only, key file first', async () => {
    await file(
      settings(),
      '{"credential_source":"ai_gateway_api_key","permission_mode":"auto"}'
    );
    const p = planned(await move()).plan;
    expect(p.changes.map(c => c.path)).toEqual([keyFile(), settings()]);
    const s = change(p, settings());
    expect(JSON.parse(s.next!)).toEqual({
      credential_source: 'ai_gateway_api_key',
      permission_mode: 'auto',
      gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
    });
    expect(s.next).not.toContain('vgl_');
    expect(s.mode).toBeUndefined();
    const k = change(p, keyFile());
    expect(k.status).toBe('create');
    expect(k.next).toBe(`${tokenOf('fx')}\n`);
    expect(k.mode).toBe(0o600);
  });

  it('with no settings file, creates both, and writes no credential_source', async () => {
    const p = planned(await move()).plan;
    expect(p.changes.map(c => c.status)).toEqual(['create', 'create']);
    expect(change(p, settings()).next).toBe(
      [
        '{',
        '  "gateway_endpoint": {',
        '    "base_url": "http://127.0.0.1:7396",',
        '    "key_file": "vercel-ai-gateway-local.key"',
        '  }',
        '}',
        '',
      ].join('\n')
    );
  });

  it.each([
    [
      'an earlier move on another port',
      {
        base_url: 'http://127.0.0.1:7384',
        key_file: FX_PROXY_KEY_FILE,
      },
    ],
    [
      'an endpoint with a member of its own',
      { base_url: ROOT, key_file: FX_PROXY_KEY_FILE, note: 'mine' },
    ],
    ['another key file', { base_url: ROOT, key_file: 'other.key' }],
    ['an endpoint that is not an object', 'http://127.0.0.1:7384'],
  ])('over %s, leaves exactly the two members', async (_, endpoint) => {
    await file(
      settings(),
      `${JSON.stringify(
        {
          credential_source: 'fx_login',
          model: 'some/model',
          gateway_endpoint: endpoint,
        },
        null,
        2
      )}\n`
    );
    await file(keyFile(), `${tokenOf('fx').replace(MAC, 'b2xk')}\n`);
    const p = planned(await move()).plan;
    expect(JSON.parse(change(p, settings()).next!)).toEqual({
      credential_source: 'fx_login',
      model: 'some/model',
      gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
    });
    expect(change(p, keyFile()).status).toBe('update');
  });

  it("merges into the settings fx itself rewrites, keeping every other key and the file's formatting", async () => {
    const before = [
      '{',
      '    "model": "some/model",',
      '    "permission_mode": "auto",',
      '    "workspaces": {',
      '        "/w": {',
      '            "model": "other/model"',
      '        }',
      '    }',
      '}',
      '',
    ].join('\n');
    await file(settings(), before);
    const next = change(planned(await move()).plan, settings()).next!;
    expect(next.startsWith('{\n    "model": "some/model",\n')).toBe(true);
    expect(JSON.parse(next)).toEqual({
      ...JSON.parse(before),
      gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
    });
  });

  it('reads the base URL whenever the object is there and valid, whatever credential_source says', () => {
    const proxy = fx.proxy;
    if (proxy?.kind !== 'files') throw new Error('no file plan');
    const endpoint = { base_url: ROOT, key_file: FX_PROXY_KEY_FILE };
    for (const credential_source of [
      undefined,
      'fx_login',
      'ai_gateway_api_key',
      'gateway_endpoint',
    ]) {
      expect(
        proxy.endpoint([{ credential_source, gateway_endpoint: endpoint }])
      ).toBe(ROOT);
    }
    expect(
      proxy.endpoint([{ gateway_endpoint: { ...endpoint, note: 1 } }])
    ).toBe(ROOT);
    expect(
      proxy.endpoint([
        { gateway_endpoint: { ...endpoint, base_url: 'http://[::1]:7396/' } },
      ])
    ).toBe('http://[::1]:7396/');
    for (const gateway_endpoint of [
      ROOT,
      null,
      [endpoint],
      { base_url: 1, key_file: FX_PROXY_KEY_FILE },
      { base_url: ROOT },
      { key_file: FX_PROXY_KEY_FILE },
      { ...endpoint, base_url: 'http://localhost:7396' },
      { ...endpoint, base_url: 'http://127.0.0.1' },
      { ...endpoint, base_url: `${ROOT}/v1` },
      { ...endpoint, key_file: '../escape.key' },
      { ...endpoint, key_file: 'token.txt' },
    ]) {
      expect(proxy.endpoint([{ gateway_endpoint }])).toBeUndefined();
    }
    expect(proxy.endpoint([{ credential_source: 'fx_login' }])).toBeUndefined();
    expect(proxy.endpoint([undefined, undefined])).toBeUndefined();
  });

  it('refuses localhost, which fx does not take, quoting nothing', async () => {
    await file(settings(), '{"permission_mode":"auto"}');
    const result = await move('http://localhost:7396');
    expect(result).toMatchObject({ status: 'refused', code: 'bad-base-url' });
    if (result.status === 'refused') {
      expect(result.message).not.toContain('7396');
    }
  });

  it('writes [::1] as given, which fx takes; planProxy itself takes only 127.0.0.1 and localhost', async () => {
    const proxy = fx.proxy;
    if (proxy?.kind !== 'files') throw new Error('no file plan');
    const v6 = 'http://[::1]:7396';
    const [, s] = proxy.plan({ home, baseUrl: v6, token: tokenOf('fx') });
    const next = s.transform(null)!;
    expect(JSON.parse(next)).toEqual({
      gateway_endpoint: { base_url: v6, key_file: FX_PROXY_KEY_FILE },
    });
    expect(proxy.endpoint([JSON.parse(next)])).toBe(v6);
    for (const bad of [
      'http://localhost:7396',
      'http://127.0.0.1',
      'http://127.0.0.1:0',
      'http://127.0.0.1:65536',
      'http://[::2]:7396',
      'https://127.0.0.1:7396',
    ]) {
      const [, refused] = proxy.plan({
        home,
        baseUrl: bad,
        token: tokenOf('fx'),
      });
      expect(() => refused.transform(null)).toThrow(/not localhost/);
    }
    // The shared root check runs first and does not take [::1] yet.
    expect(await move(v6)).toMatchObject({
      status: 'refused',
      code: 'bad-base-url',
    });
  });

  it('refuses settings that do not parse, and plans neither file', async () => {
    for (const text of ['{"model": ', '[]', '"text"']) {
      await file(settings(), text);
      const result = await move();
      expect(result).toMatchObject({ status: 'refused', code: 'unreadable' });
      expect('plan' in result).toBe(false);
    }
  });

  it('is not offered or planned on native Windows', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    try {
      Object.defineProperty(process, 'platform', {
        ...descriptor,
        value: 'win32',
      });
      expect(proxyAgents().map(agent => agent.id)).not.toContain('fx');
      expect(
        await planProxy('fx', { home, baseUrl: ROOT, token: tokenOf('fx') })
      ).toMatchObject({ status: 'refused', code: 'platform-unsupported' });
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });

  it('notes the fx version it needs, quoting nothing from the file, and no credential_source', async () => {
    await file(
      settings(),
      JSON.stringify({
        workspaces: {
          '/secret/project': { credential_source: 'ai_gateway_api_key' },
        },
      })
    );
    const p = planned(await move()).plan;
    const words = JSON.stringify(p.notes);
    expect(words).toContain(FX_GATEWAY_ENDPOINT_MIN_VERSION);
    expect(words).toContain('fx upgrade');
    expect(words).not.toContain('credential_source');
    expect(words).not.toContain('/secret/project');
  });

  describe.skipIf(process.platform === 'win32')(
    "applied with the library's writer",
    () => {
      const before =
        '{\n  "model": "some/model",\n  "permission_mode": "auto"\n}\n';

      async function apply() {
        await file(settings(), before);
        const p = planned(await move()).plan;
        const applied = await applySetupPlan(p);
        expect(applied.results.map(r => r.path)).toEqual([
          keyFile(),
          settings(),
        ]);
        return applied.receipt;
      }

      it('writes the key file owner-only before the settings, and its receipt undoes both', async () => {
        const receipt = await apply();
        expect((await stat(keyFile())).mode & 0o777).toBe(0o600);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
        const moved = JSON.parse(await readFile(settings(), 'utf8'));
        expect(moved).toEqual({
          model: 'some/model',
          permission_mode: 'auto',
          gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
        });
        const result = await revertReceipt(receipt);
        expect(result.conflicts).toEqual([]);
        expect(result.errors).toEqual([]);
        await expect(readFile(keyFile(), 'utf8')).rejects.toThrow();
        expect(await readFile(settings(), 'utf8')).toBe(before);
      });

      it("after fx rewrote other keys, puts back only the move's object, keeps fx's edit, and deletes the key file after", async () => {
        const receipt = await apply();
        // fx saves its own settings in ordinary use, such as a model picked with /model.
        const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
        rewritten.models = { gateway: 'another/model' };
        await writeFile(settings(), `${JSON.stringify(rewritten, null, 2)}\n`);

        const result = await revertReceipt(receipt);
        expect(result.conflicts).toEqual([]);
        expect(result.errors).toEqual([]);
        // The settings stop naming the key file before it goes.
        expect(result.reverted).toEqual([
          { path: settings(), action: 'restored' },
          { path: keyFile(), action: 'deleted' },
        ]);
        await expect(readFile(keyFile(), 'utf8')).rejects.toThrow();
        expect(await readFile(settings(), 'utf8')).toBe(
          '{\n  "model": "some/model",\n  "permission_mode": "auto",\n  "models": {\n    "gateway": "another/model"\n  }\n}\n'
        );
      });

      it('does the same from a receipt that names its owners only by display name', async () => {
        const receipt = await apply();
        for (const entry of receipt.entries) {
          expect(entry.ownerIds).toEqual(['fx']);
          delete entry.ownerIds;
        }
        const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
        rewritten.models = { gateway: 'another/model' };
        await writeFile(settings(), JSON.stringify(rewritten));
        const result = await revertReceipt(receipt);
        expect(result.conflicts).toEqual([]);
        expect(JSON.parse(await readFile(settings(), 'utf8'))).toEqual({
          model: 'some/model',
          permission_mode: 'auto',
          models: { gateway: 'another/model' },
        });
      });

      it('from no settings file, keeps what fx wrote since, and deletes a file with nothing else left', async () => {
        await rm(settings(), { force: true });
        const p = planned(await move()).plan;
        const { receipt } = await applySetupPlan(p);
        await writeFile(
          settings(),
          `${JSON.stringify(
            {
              gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
              models: { gateway: 'another/model' },
            },
            null,
            2
          )}\n`
        );
        expect((await revertReceipt(receipt)).conflicts).toEqual([]);
        expect(JSON.parse(await readFile(settings(), 'utf8'))).toEqual({
          models: { gateway: 'another/model' },
        });

        await rm(settings(), { force: true });
        const again = await applySetupPlan(planned(await move()).plan);
        // Only reformatted by fx: nothing of its own is left once the object goes.
        const moved = JSON.parse(await readFile(settings(), 'utf8'));
        await writeFile(settings(), JSON.stringify(moved));
        const result = await revertReceipt(again.receipt);
        expect(result.conflicts).toEqual([]);
        expect(result.reverted).toContainEqual({
          path: settings(),
          action: 'deleted',
        });
        await expect(readFile(settings(), 'utf8')).rejects.toThrow();
      });

      it('an endpoint the person changed since is an edit: a conflict, and the key file stays with it', async () => {
        const receipt = await apply();
        const edited = JSON.parse(await readFile(settings(), 'utf8'));
        edited.gateway_endpoint = {
          base_url: 'http://127.0.0.1:8787',
          key_file: FX_PROXY_KEY_FILE,
        };
        const text = `${JSON.stringify(edited, null, 2)}\n`;
        await writeFile(settings(), text);
        const result = await revertReceipt(receipt);
        expect(result).toEqual({
          reverted: [],
          conflicts: [settings()],
          errors: [],
          held: [keyFile()],
        });
        expect(await readFile(settings(), 'utf8')).toBe(text);
        // The person's endpoint still names it.
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });

      it("records a move's entries as a move's, and key mode's not", async () => {
        const receipt = await apply();
        expect(receipt.entries.map(e => [e.path, e.proxy])).toEqual([
          [keyFile(), true],
          [settings(), true],
        ]);
        const keyMode = await applySetupPlan(
          await buildSetupPlan([getAgentById('fx')!], {
            apiKey: KEY,
            home,
            useKeychain: false,
            shellRcOverride: join(home, '.zshrc'),
          })
        );
        expect(keyMode.receipt.entries.some(e => e.proxy)).toBe(false);
      });

      it("reverting key mode after a later move is a conflict, and the move's endpoint stays", async () => {
        await file(settings(), before);
        const keyMode = await applySetupPlan(
          await buildSetupPlan([getAgentById('fx')!], {
            apiKey: KEY,
            home,
            useKeychain: false,
            shellRcOverride: join(home, '.zshrc'),
          })
        );
        await applySetupPlan(planned(await move()).plan);
        const moved = await readFile(settings(), 'utf8');
        const result = await revertReceipt(keyMode.receipt);
        expect(result.conflicts).toEqual([settings()]);
        expect(result.reverted.map(r => r.path)).not.toContain(settings());
        expect(result.held).toEqual([]);
        expect(await readFile(settings(), 'utf8')).toBe(moved);
        expect(JSON.parse(moved)).toMatchObject({
          credential_source: 'ai_gateway_api_key',
          gateway_endpoint: { base_url: ROOT, key_file: FX_PROXY_KEY_FILE },
        });
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });

      it('an entry that held more than gateway settings is never unmoved', async () => {
        const receipt = await apply();
        const entry = receipt.entries.find(e => e.path === settings())!;
        entry.kinds = ['gateway', 'mcp'];
        const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
        rewritten.models = { gateway: 'another/model' };
        const text = `${JSON.stringify(rewritten, null, 2)}\n`;
        await writeFile(settings(), text);
        const result = await revertReceipt(receipt);
        expect(result.conflicts).toEqual([settings()]);
        expect(result.held).toEqual([keyFile()]);
        expect(await readFile(settings(), 'utf8')).toBe(text);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });

      it("reverting an older move's receipt leaves a later move's endpoint, and the key file it names", async () => {
        await file(settings(), before);
        // Backups of their own, so the older receipt still has the file as it was before it.
        const keep = { backup: { strategy: 'timestamped' as const } };
        const older = await applySetupPlan(
          planned(await move('http://127.0.0.1:7384')).plan,
          keep
        );
        const later = await applySetupPlan(planned(await move()).plan, keep);
        // The same token: the later move left the key file as the older one wrote it.
        expect(later.receipt.entries.map(e => e.path)).toEqual([settings()]);
        const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
        rewritten.models = { gateway: 'another/model' };
        const text = `${JSON.stringify(rewritten, null, 2)}\n`;
        await writeFile(settings(), text);

        const result = await revertReceipt(older.receipt);
        expect(result).toEqual({
          reverted: [],
          conflicts: [settings()],
          errors: [],
          held: [keyFile()],
        });
        expect(await readFile(settings(), 'utf8')).toBe(text);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);

        // The later receipt puts back the older move's endpoint, and keeps fx's edit.
        const undone = await revertReceipt(later.receipt);
        expect(undone.conflicts).toEqual([]);
        expect(JSON.parse(await readFile(settings(), 'utf8'))).toEqual({
          model: 'some/model',
          permission_mode: 'auto',
          gateway_endpoint: {
            base_url: 'http://127.0.0.1:7384',
            key_file: FX_PROXY_KEY_FILE,
          },
          models: { gateway: 'another/model' },
        });
      });

      it("with one sibling backup, a later move's run replaced the older receipt's: an error, and nothing changes", async () => {
        await file(settings(), before);
        const older = await applySetupPlan(
          planned(await move('http://127.0.0.1:7384')).plan
        );
        await applySetupPlan(planned(await move()).plan);
        const moved = await readFile(settings(), 'utf8');
        const result = await revertReceipt(older.receipt);
        expect(result.conflicts).toEqual([]);
        expect(result.errors).toEqual([
          {
            path: settings(),
            message: expect.stringContaining('replaced by a later run'),
          },
        ]);
        expect(result.held).toEqual([keyFile()]);
        expect(await readFile(settings(), 'utf8')).toBe(moved);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });

      it.each([
        ['deleted', (path: string) => rm(path, { force: true })],
        [
          'replaced by another run',
          (path: string) => writeFile(path, '{"model":"from/another/run"}\n'),
        ],
      ])('unchanged settings whose backup was %s: an error found before any file is touched, and the key file stays', async (_, spoil) => {
        const receipt = await apply();
        const entry = receipt.entries.find(e => e.path === settings())!;
        await spoil(entry.backupPath!);
        const moved = await readFile(settings(), 'utf8');
        const result = await revertReceipt(receipt);
        expect(result).toEqual({
          reverted: [],
          conflicts: [],
          errors: [{ path: settings(), message: expect.any(String) }],
          held: [keyFile()],
        });
        expect(await readFile(settings(), 'utf8')).toBe(moved);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });

      it("a backup that can't be read is an error, not a conflict, and the key file stays", async () => {
        const receipt = await apply();
        const entry = receipt.entries.find(e => e.path === settings())!;
        await rm(entry.backupPath!, { force: true });
        const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
        rewritten.models = { gateway: 'another/model' };
        await writeFile(settings(), JSON.stringify(rewritten));
        const result = await revertReceipt(receipt);
        expect(result.conflicts).toEqual([]);
        expect(result.errors).toEqual([
          { path: settings(), message: expect.stringContaining('is gone') },
        ]);
        expect(result.held).toEqual([keyFile()]);
        expect(await readFile(keyFile(), 'utf8')).toBe(`${tokenOf('fx')}\n`);
      });
    }
  );

  describe('unmove', () => {
    const unmove = (
      path: string,
      before: string | null,
      now: string,
      afterSha256?: string
    ) => {
      const proxy = fx.proxy;
      if (proxy?.kind !== 'files' || !proxy.unmove) {
        throw new Error('no unmove');
      }
      return proxy.unmove(path, before, now, afterSha256);
    };
    const sha = (text: string) =>
      createHash('sha256').update(text).digest('hex');
    /** The settings file a move to `baseUrl` writes over `before`, as planned. */
    const movedFrom = (before: string | null, baseUrl = ROOT) => {
      const proxy = fx.proxy;
      if (proxy?.kind !== 'files') throw new Error('no file plan');
      const [, s] = proxy.plan({ home, baseUrl, token: tokenOf('fx') });
      return s.transform(before)!;
    };
    const ours = { base_url: ROOT, key_file: FX_PROXY_KEY_FILE };
    const json = (value: unknown, indent: string | number = 2) =>
      `${JSON.stringify(value, null, indent)}\n`;

    it('a file the move created: null with nothing else left, else what fx wrote', () => {
      expect(
        unmove(settings(), null, json({ gateway_endpoint: ours }))
      ).toBeNull();
      expect(
        unmove(
          settings(),
          null,
          json({ gateway_endpoint: ours, models: { gateway: 'm' } })
        )
      ).toBe(json({ models: { gateway: 'm' } }));
    });

    it("an existing file: the object goes, fx's other keys and the file's indentation stay", () => {
      const before = json({ model: 'a', permission_mode: 'auto' }, 4);
      const now = json(
        {
          model: 'b',
          permission_mode: 'auto',
          gateway_endpoint: ours,
          models: { gateway: 'm' },
        },
        4
      );
      expect(unmove(settings(), before, now)).toBe(
        json(
          { model: 'b', permission_mode: 'auto', models: { gateway: 'm' } },
          4
        )
      );
      // A file fx keeps on one line stays on one line.
      expect(
        unmove(
          settings(),
          '{"model":"a"}',
          JSON.stringify({ model: 'b', gateway_endpoint: ours })
        )
      ).toBe('{"model":"b"}');
    });

    it("the person's own earlier object comes back where it is, and an earlier move's too", () => {
      for (const earlier of [
        { base_url: 'http://127.0.0.1:8787', key_file: 'my-gateway.key' },
        { base_url: 'http://127.0.0.1:8787', key_file: 'my.key', note: 1 },
        { base_url: 'http://127.0.0.1:7384', key_file: FX_PROXY_KEY_FILE },
        'not an object',
      ]) {
        const before = json({ gateway_endpoint: earlier, model: 'a' });
        const now = json({ gateway_endpoint: ours, model: 'b' });
        expect(unmove(settings(), before, now)).toBe(
          json({ gateway_endpoint: earlier, model: 'b' })
        );
      }
    });

    it("is undefined where the object is not the move's, or a text does not parse", () => {
      const before = json({ model: 'a' });
      for (const endpoint of [
        { base_url: ROOT, key_file: 'my-gateway.key' },
        { ...ours, base_url: 'http://localhost:7396' },
        { ...ours, base_url: `${ROOT}/v1` },
        { base_url: ROOT },
        ROOT,
        null,
      ]) {
        expect(
          unmove(settings(), before, json({ gateway_endpoint: endpoint }))
        ).toBeUndefined();
      }
      // Gone already.
      expect(unmove(settings(), before, json({ model: 'b' }))).toBeUndefined();
      // The same object before: this write didn't set it.
      expect(
        unmove(
          settings(),
          json({ gateway_endpoint: ours }),
          json({ gateway_endpoint: ours, model: 'b' })
        )
      ).toBeUndefined();
      for (const [was, now] of [
        [before, '{"gateway_endpoint": '],
        ['{"model": ', json({ gateway_endpoint: ours })],
        [before, '[]'],
        ['"text"', json({ gateway_endpoint: ours })],
      ]) {
        expect(unmove(settings(), was, now)).toBeUndefined();
      }
    });

    it("with the write's hash, undoes only the endpoint that write produced", () => {
      const before = json({ model: 'a' });
      const written = movedFrom(before, 'http://127.0.0.1:7384');
      const now = json({
        ...JSON.parse(written),
        models: { gateway: 'm' },
      });
      expect(unmove(settings(), before, now, sha(written))).toBe(
        json({ model: 'a', models: { gateway: 'm' } })
      );
      // A later move to another port: not this write's object.
      const later = json({
        ...JSON.parse(written),
        gateway_endpoint: ours,
        models: { gateway: 'm' },
      });
      expect(unmove(settings(), before, later, sha(written))).toBeUndefined();
      // Another hash: the write was from other settings.
      expect(
        unmove(settings(), before, now, sha(movedFrom(json({ model: 'b' }))))
      ).toBeUndefined();
      // From no file.
      const created = movedFrom(null);
      expect(
        unmove(settings(), null, json({ gateway_endpoint: ours }), sha(created))
      ).toBeNull();
    });

    it('is undefined for an object with a member someone added', () => {
      expect(
        unmove(
          settings(),
          json({ model: 'a' }),
          json({ model: 'a', gateway_endpoint: { ...ours, note: 'mine' } })
        )
      ).toBeUndefined();
    });

    it('is undefined for the key file, which the caller deletes itself', () => {
      expect(unmove(keyFile(), null, `${tokenOf('fx')}\n`)).toBeUndefined();
      expect(
        unmove(keyFile(), null, json({ gateway_endpoint: ours }))
      ).toBeUndefined();
    });
  });
});

describe('fx version', () => {
  /** Made-up binary bytes from a fixed seed, with `marks` written in at spread-out offsets. */
  function binary(size: number, marks: string[]): Uint8Array {
    const bytes = new Uint8Array(size);
    let seed = 0x2545f491;
    for (let i = 0; i < size; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      bytes[i] = seed >>> 24;
    }
    marks.forEach((mark, i) => {
      const at = Math.floor(((i + 1) * size) / (marks.length + 1));
      bytes[at - 1] = 0;
      bytes.set(Buffer.from(mark, 'latin1'), at);
      bytes[at + mark.length] = 0;
    });
    return bytes;
  }

  it('finds fx/<version> in a binary, as fx 0.0.20 holds it', () => {
    expect(fxVersionFromBinary(binary(4096, ['fx v0.0.20', 'fx/0.0.20']))).toBe(
      '0.0.20'
    );
    expect(fxVersionFromBinary(binary(8192, ['fx/0.0.21']))).toBe('0.0.21');
    expect(fxVersionFromBinary(binary(6000, ['fx/1.12.300']).buffer)).toBe(
      '1.12.300'
    );
    // The same version twice is one version.
    expect(fxVersionFromBinary(binary(5000, ['fx/0.0.21', 'fx/0.0.21']))).toBe(
      '0.0.21'
    );
  });

  it('reads a view in place, and a hit at either end of the bytes', () => {
    const whole = binary(9000, ['fx/0.0.20']);
    // A view into a larger buffer that leaves the hit out, then one that keeps it.
    expect(fxVersionFromBinary(whole.subarray(0, 100))).toBeUndefined();
    expect(fxVersionFromBinary(whole.subarray(4000, 5000))).toBe('0.0.20');
    expect(fxVersionFromBinary(Buffer.from('fx/0.0.21', 'latin1'))).toBe(
      '0.0.21'
    );
    expect(fxVersionFromBinary(Buffer.from('\0\0fx/0.0.21\0', 'latin1'))).toBe(
      '0.0.21'
    );
    // The longest version, and one digit too many.
    expect(
      fxVersionFromBinary(Buffer.from('\0fx/999999.999999.999999\0', 'latin1'))
    ).toBe('999999.999999.999999');
    expect(
      fxVersionFromBinary(Buffer.from('\0fx/0.0.1234567\0', 'latin1'))
    ).toBeUndefined();
  });

  it('finds nothing without the string, inside a longer name, or with two versions', () => {
    expect(fxVersionFromBinary(binary(4096, []))).toBeUndefined();
    expect(fxVersionFromBinary(binary(4096, ['fx v0.0.21']))).toBeUndefined();
    expect(fxVersionFromBinary(binary(4096, ['libfx/0.0.21']))).toBeUndefined();
    expect(fxVersionFromBinary(binary(4096, ['fx/0.0.21.4']))).toBeUndefined();
    expect(fxVersionFromBinary(binary(4096, ['fx/0.0']))).toBeUndefined();
    expect(
      fxVersionFromBinary(binary(4096, ['fx/0.0.20', 'fx/0.0.21']))
    ).toBeUndefined();
    expect(fxVersionFromBinary(new Uint8Array())).toBeUndefined();
  });

  it('compares by major, minor, then patch against the minimum', () => {
    expect(FX_GATEWAY_ENDPOINT_MIN_VERSION).toBe('0.0.21');
    for (const version of [
      '0.0.21',
      'v0.0.21',
      '0.0.22',
      '0.0.100',
      '0.1.0',
      '1.0.0',
      '0.0.21-rc.1',
    ]) {
      expect(fxSupportsGatewayEndpoint(version)).toBe(true);
    }
    for (const version of [
      '0.0.20',
      '0.0.9',
      '0.0.2',
      '0.0',
      'latest',
      '',
      undefined,
    ]) {
      expect(fxSupportsGatewayEndpoint(version)).toBe(false);
    }
  });
});

it('every agent with proxy support says how', () => {
  for (const agent of CODING_AGENTS) {
    if (!agent.proxy) continue;
    expect(['files', 'steps']).toContain(agent.proxy.kind);
    if (agent.proxy.kind === 'files') {
      expect(agent.proxy.files('/h').length).toBeGreaterThan(0);
      // In the home, with the platform's separator: \h\ on Windows.
      for (const path of agent.proxy.files('/h')) {
        expect(path.startsWith(join('/h') + sep)).toBe(true);
      }
    } else {
      expect(agent.proxy.steps).toBeDefined();
    }
  }
});

describe('Claude Desktop', () => {
  /** Runs `body` as if on macOS, where Claude Desktop's third-party mode is the only one proxy mode writes. */
  async function onMac<T>(body: () => Promise<T>): Promise<T> {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', {
      ...descriptor,
      value: 'darwin',
    });
    try {
      return await body();
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  }

  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
  const read = async (path: string) => JSON.parse(await readFile(path, 'utf8'));
  const DESKTOP_1_ID = '7de231bd-3131-49b4-816a-b67524a11fd1';
  const KIT_1 = {
    name: 'Vercel',
    transport: 'stdio',
    command: '/Users/someone/.config/kit/bin/kit',
    args: [
      'mcp',
      '--agent',
      'claude-desktop',
      '--url',
      'https://kit.vercel.sh',
    ],
    toolPolicy: { '*': 'allow', approve_access: 'ask' },
  };
  const OTHER_CONNECTOR = {
    name: 'Notes',
    transport: 'stdio',
    command: '/usr/local/bin/notes-mcp',
  };
  const DESKTOP_1_PROFILE = {
    claudeAiImport: { bannerBehavior: 'detect', enabled: false },
    coworkEgressAllowedHosts: ['example.com'],
    deploymentDisplayName: 'Vercel',
    inferenceCredentialHelper: '/usr/bin/security',
    inferenceCredentialHelperArgs: [
      'find-generic-password',
      '-s',
      'Vercel AI Gateway',
      '-w',
    ],
    inferenceCredentialHelperTtlSec: 3600,
    inferenceCredentialKind: 'helper-script',
    inferenceGatewayApiKey: KEY,
    inferenceGatewayBaseUrl: 'https://ai-gateway.vercel.sh/claude-desktop',
    inferenceProvider: 'gateway',
    managedMcpServers: [KIT_1, OTHER_CONNECTOR],
    organizationInstructions: 'Use my skills.',
  };

  /** Desktop 1.0's setup: third-party mode, its "Vercel" profile applied, with its key and its Kit. */
  async function desktop1() {
    const [config, meta] = claudeDesktopProxyFiles(home);
    const profile = join(dirname(meta), `${DESKTOP_1_ID}.json`);
    await file(
      config,
      json({ deploymentMode: '3p', preferences: { quick: true } })
    );
    await file(
      meta,
      json({
        appliedId: DESKTOP_1_ID,
        entries: [{ id: DESKTOP_1_ID, name: 'Vercel' }],
      })
    );
    await file(profile, json(DESKTOP_1_PROFILE));
    return profile;
  }

  const move = (
    extraChanges?: Parameters<typeof planProxy>[1]['extraChanges']
  ) =>
    planProxy('claude-desktop', {
      home,
      baseUrl: ROOT,
      token: tokenOf('claude-desktop'),
      binary: BINARY,
      ...(extraChanges ? { extraChanges } : {}),
    });

  it("moves 1.0's setup onto a profile of its own, applied in its place, with no token in any file", async () => {
    await onMac(async () => {
      const desktop1Profile = await desktop1();
      const before = await readFile(desktop1Profile, 'utf8');
      const result = planned(await move());
      const [config, meta, profile] = claudeDesktopProxyFiles(home);
      // The profile first, the list that applies it next, the mode last.
      expect(result.plan.changes.map(c => c.path)).toEqual([
        profile,
        meta,
        config,
      ]);
      expect(JSON.stringify(result.plan)).not.toContain(
        tokenOf('claude-desktop')
      );
      expect(JSON.stringify(result.plan.notes)).not.toContain(
        'claude.ai sign-in'
      );
      await write(result.plan);

      expect(await read(profile)).toEqual({
        // The rest of 1.0's profile, copied as it was: its Kit, its hosts, its import and its instructions.
        claudeAiImport: { bannerBehavior: 'detect', enabled: false },
        coworkEgressAllowedHosts: ['example.com'],
        deploymentDisplayName: 'Vercel',
        managedMcpServers: [KIT_1, OTHER_CONNECTOR],
        organizationInstructions: 'Use my skills.',
        // Its inference settings replaced, the key among them.
        inferenceProvider: 'gateway',
        inferenceGatewayBaseUrl: `${ROOT}/claude-desktop`,
        inferenceCredentialKind: 'helper-script',
        inferenceCredentialHelper: BINARY,
        inferenceCredentialHelperArgs: ['token', 'claude-desktop'],
        inferenceCredentialHelperTtlSec: 3600,
      });
      expect(await read(meta)).toEqual({
        appliedId: CLAUDE_DESKTOP_PROFILE_ID,
        entries: [
          { id: DESKTOP_1_ID, name: 'Vercel' },
          { id: CLAUDE_DESKTOP_PROFILE_ID, name: CLAUDE_DESKTOP_PROFILE_NAME },
        ],
      });
      expect(await read(config)).toEqual({
        deploymentMode: '3p',
        preferences: { quick: true },
      });
      // 1.0's own profile, the one Restore or 1.0's Configure goes back to, isn't touched.
      expect(await readFile(desktop1Profile, 'utf8')).toBe(before);

      const again = planned(await move());
      expect(again.plan.changes.map(c => c.status)).toEqual([
        'unchanged',
        'unchanged',
        'unchanged',
      ]);
    });
  });

  it('moves it off its claude.ai sign-in, and says so', async () => {
    await onMac(async () => {
      const result = planned(await move());
      const [config, , profile] = claudeDesktopProxyFiles(home);
      expect(result.plan.changes.map(c => c.status)).toEqual([
        'create',
        'create',
        'create',
      ]);
      expect(JSON.stringify(result.plan.notes)).toContain(
        'leaves its claude.ai sign-in'
      );
      await write(result.plan);
      expect(await read(config)).toEqual({ deploymentMode: '3p' });
      expect(await read(profile)).toMatchObject({
        deploymentDisplayName: 'Vercel',
        coworkEgressAllowedHosts: ['*'],
        claudeAiImport: { enabled: true, bannerBehavior: 'detect' },
        inferenceGatewayBaseUrl: `${ROOT}/claude-desktop`,
      });
    });
  });

  it("refuses without AI Gateway Local's program, or a profile list it can't read, quoting nothing", async () => {
    await onMac(async () => {
      for (const binary of [
        undefined,
        'ai-gateway-local',
        '/usr/bin/security',
      ]) {
        const result = await planProxy('claude-desktop', {
          home,
          baseUrl: ROOT,
          token: tokenOf('claude-desktop'),
          ...(binary ? { binary } : {}),
        });
        expect(result).toMatchObject({ status: 'refused', code: 'no-binary' });
      }
      const [, meta] = claudeDesktopProxyFiles(home);
      await file(meta, '{ "appliedId": "secret-looking-value",');
      const result = await move();
      expect(result).toMatchObject({ status: 'refused', code: 'unreadable' });
      expect(JSON.stringify(result)).not.toContain('secret-looking-value');
    });
  });

  it("masks a copied connector's env and headers in the preview, and writes the profile owner-only", async () => {
    await onMac(async () => {
      const desktop1Profile = await desktop1();
      const secret = 'notes-secret-0123456789abcdef';
      const header = 'Bearer header-secret-0123456789';
      await file(
        desktop1Profile,
        json({
          ...DESKTOP_1_PROFILE,
          managedMcpServers: [
            KIT_1,
            {
              ...OTHER_CONNECTOR,
              env: { NOTES_TOKEN: secret },
              headers: { Authorization: header },
            },
          ],
        })
      );
      const { plan } = planned(await move());
      const profile = plan.changes.find(
        c => c.path === claudeDesktopProxyFiles(home)[2]
      );
      if (!profile?.next) throw new Error('no profile change');
      expect(profile.mode).toBe(0o600);
      // Copied as it was: the connector keeps its credentials, so the diff has to hide them.
      expect(profile.next).toContain(secret);
      const secrets = mcpSecrets(plan.changes);
      expect(secrets).toContain(secret);
      expect(secrets).toContain(header);
      const diff = renderDiff(profile.current ?? '', profile.next, { secrets });
      expect(diff).not.toContain(secret);
      expect(diff).not.toContain(header);
    });
  });

  it('is not offered off macOS', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(process, 'platform')!;
    Object.defineProperty(process, 'platform', {
      ...descriptor,
      value: 'linux',
    });
    try {
      expect(proxyAgents().map(agent => agent.id)).not.toContain(
        'claude-desktop'
      );
      expect(await move()).toMatchObject({
        status: 'refused',
        code: 'platform-unsupported',
      });
    } finally {
      Object.defineProperty(process, 'platform', descriptor);
    }
  });

  it("key mode is the app's own dialog: no file, no export", () => {
    const plan = claudeDesktop.buildPlan({ apiKey: KEY, home });
    expect(plan.fileChanges).toEqual([]);
    expect(plan.envExports).toEqual([]);
    expect(plan.actionRequired).toBe(true);
    expect(plan.notes.join('\n')).toContain('Configure Third-Party Inference');
    expect(plan.notes.join('\n')).not.toContain(KEY);
  });

  it("a second move copies the profile applied now, after 1.0's Configure switched back and it changed", async () => {
    await onMac(async () => {
      const desktop1Profile = await desktop1();
      await write(planned(await move()).plan);
      const [, meta, profile] = claudeDesktopProxyFiles(home);
      // 1.0's Configure applies its own profile again; the person then changes it.
      await file(
        meta,
        json({
          appliedId: DESKTOP_1_ID,
          entries: [{ id: DESKTOP_1_ID, name: 'Vercel' }],
        })
      );
      const added = {
        name: 'Docs',
        transport: 'stdio',
        command: '/usr/local/bin/docs-mcp',
      };
      await file(
        desktop1Profile,
        json({
          ...DESKTOP_1_PROFILE,
          managedMcpServers: [KIT_1, OTHER_CONNECTOR, added],
          coworkEgressAllowedHosts: ['a.example'],
        })
      );
      await write(planned(await move()).plan);
      expect(await read(profile)).toMatchObject({
        managedMcpServers: [KIT_1, OTHER_CONNECTOR, added],
        coworkEgressAllowedHosts: ['a.example'],
      });
      expect((await read(meta)).appliedId).toBe(CLAUDE_DESKTOP_PROFILE_ID);
    });
  });

  it('drops bootstrap settings, and leaves a copied profile without web-fetch hosts without them', async () => {
    await onMac(async () => {
      const desktop1Profile = await desktop1();
      const { coworkEgressAllowedHosts: _hosts, ...noHosts } =
        DESKTOP_1_PROFILE;
      await file(
        desktop1Profile,
        json({
          ...noHosts,
          bootstrapUrl: 'https://example.com/bootstrap',
          bootstrapHeaders: { Authorization: 'Bearer boot-secret-0123456789' },
        })
      );
      const { plan } = planned(await move());
      await write(plan);
      const moved = await read(claudeDesktopProxyFiles(home)[2]);
      expect(
        Object.keys(moved).filter(key => key.startsWith('bootstrap'))
      ).toEqual([]);
      expect(JSON.stringify(plan)).not.toContain('boot-secret');
      // Unset in a copied third-party profile means none: the move doesn't widen it.
      expect(moved.coworkEgressAllowedHosts).toBeUndefined();
    });
  });

  it("says when the applied profile can't be read, and refuses a profile list it can't read", async () => {
    await onMac(async () => {
      const desktop1Profile = await desktop1();
      await file(desktop1Profile, '{ "inferenceProvider": ');
      const { plan } = planned(await move());
      expect(JSON.stringify(plan.notes)).toContain(
        "applied profile couldn't be read"
      );
      const [, meta] = claudeDesktopProxyFiles(home);
      await file(
        meta,
        json({ appliedId: DESKTOP_1_ID, entries: { id: DESKTOP_1_ID } })
      );
      expect(await move()).toMatchObject({
        status: 'refused',
        code: 'unreadable',
      });
    });
  });

  it("a move applied with the library's writer is undone by its receipt", async () => {
    await desktop1();
    const [config, meta, profile] = claudeDesktopProxyFiles(home);
    const before = {
      config: await readFile(config, 'utf8'),
      meta: await readFile(meta, 'utf8'),
    };
    // Planned as on macOS, where Claude Desktop is set up; written and undone on this platform, whose own
    // access-list tools the writer runs for the new owner-only profile.
    const plan = await onMac(async () => planned(await move()).plan);
    const { receipt } = await applySetupPlan(plan);
    expect((await read(meta)).appliedId).toBe(CLAUDE_DESKTOP_PROFILE_ID);
    await revertReceipt(receipt);
    expect(await readFile(config, 'utf8')).toBe(before.config);
    expect(await readFile(meta, 'utf8')).toBe(before.meta);
    await expect(readFile(profile, 'utf8')).rejects.toThrow();
  });

  describe('Kit, through the stdio bridge', () => {
    const claudeAi = () =>
      getMcpClientById('claude-desktop')!.configPath({ home });
    const ours = {
      command: BINARY,
      args: ['mcp', '--agent', 'claude-desktop'],
    };

    async function apply(changes: Parameters<typeof planChanges>[0]) {
      for (const change of await planChanges(changes)) {
        if (change.next !== null && change.status !== 'unchanged')
          await file(change.path, change.next);
      }
    }
    const kit = () => {
      const result = proxyMcpFileChanges('claude-desktop', {
        home,
        baseUrl: ROOT,
        binary: BINARY,
      });
      if (result.status !== 'planned')
        throw new Error(`expected a plan, got ${result.reason}`);
      return result.changes;
    };

    it('refuses to run the bridge as another agent', () => {
      expect(() =>
        proxyMcpFileChanges('claude-desktop', {
          home,
          baseUrl: ROOT,
          binary: BINARY,
          agent: 'claude-code',
        })
      ).toThrow(/runs as claude-desktop/);
    });

    it("replaces 1.0's bridge in the claude.ai config, and leaves 1.0's profile alone", async () => {
      await onMac(async () => {
        const desktop1Profile = await desktop1();
        const before = await readFile(desktop1Profile, 'utf8');
        const other = { command: '/usr/bin/true' };
        await file(
          claudeAi(),
          json({
            mcpServers: {
              other,
              kit: { command: KIT_1.command, args: KIT_1.args },
            },
          })
        );
        await apply(kit());
        expect((await read(claudeAi())).mcpServers).toEqual({
          other,
          kit: ours,
        });
        expect(await readFile(desktop1Profile, 'utf8')).toBe(before);
        // Its own profile isn't there, so nothing was written for it.
        await expect(
          readFile(claudeDesktopProxyFiles(home)[2], 'utf8')
        ).rejects.toThrow();
        expect(await proxyMcpStatus('claude-desktop', { home })).toEqual({
          status: 'bridge',
          clientId: 'claude-desktop',
          path: claudeAi(),
          command: BINARY,
          agent: 'claude-desktop',
        });
      });
    });

    it("goes in the moved profile too, in place of 1.0's connector, and comes out of both again", async () => {
      await onMac(async () => {
        await desktop1();
        await write(planned(await move()).plan);
        const profile = claudeDesktopProxyFiles(home)[2];
        await apply(kit());
        const connector = {
          name: 'Vercel',
          transport: 'stdio',
          ...ours,
          toolPolicy: KIT_1.toolPolicy,
        };
        expect((await read(profile)).managedMcpServers).toEqual([
          OTHER_CONNECTOR,
          connector,
        ]);
        expect((await read(profile)).organizationInstructions).toBe(
          'Use my skills.'
        );

        const removed = removeProxyMcpFileChanges('claude-desktop', { home });
        if (removed.status !== 'planned') throw new Error('expected a plan');
        await apply(removed.changes);
        expect((await read(profile)).managedMcpServers).toEqual([
          OTHER_CONNECTOR,
        ]);
        expect((await read(claudeAi())).mcpServers ?? {}).toEqual({});
        expect(await proxyMcpStatus('claude-desktop', { home })).toMatchObject({
          status: 'none',
        });
      });
    });

    it('goes in with the move, as one plan: the move writes the profile, Kit its connector', async () => {
      await onMac(async () => {
        await desktop1();
        const result = planned(await move(kit()));
        await write(result.plan);
        const profile = await read(claudeDesktopProxyFiles(home)[2]);
        expect(profile.inferenceCredentialHelper).toBe(BINARY);
        expect(
          profile.managedMcpServers.map((s: { command: string }) => s.command)
        ).toEqual([OTHER_CONNECTOR.command, BINARY]);
        expect((await read(claudeAi())).mcpServers.kit).toEqual(ours);
      });
    });

    it('from a claude.ai sign-in, a move then Kit leaves nothing to change, and taking Kit out takes its instructions', async () => {
      await onMac(async () => {
        await write(planned(await move()).plan);
        await apply(kit());
        const profile = claudeDesktopProxyFiles(home)[2];
        expect((await read(profile)).organizationInstructions).toContain(
          'list_skills'
        );
        const again = planned(await move());
        expect(again.plan.changes.map(c => c.status)).toEqual([
          'unchanged',
          'unchanged',
          'unchanged',
        ]);
        const removed = removeProxyMcpFileChanges('claude-desktop', { home });
        if (removed.status !== 'planned') throw new Error('expected a plan');
        await apply(removed.changes);
        const left = await read(profile);
        expect(left.organizationInstructions).toBeUndefined();
        expect(left.managedMcpServers).toBeUndefined();
      });
    });

    it("set up first, Kit's bridge goes into the profile the move copies, in place of 1.0's", async () => {
      await onMac(async () => {
        await desktop1();
        // Kit before the move, as Vercel Desktop's Go Keyless does it: only the claude.ai config has a place yet.
        await apply(kit());
        await write(planned(await move()).plan);
        const profile = await read(claudeDesktopProxyFiles(home)[2]);
        expect(profile.managedMcpServers).toEqual([
          OTHER_CONNECTOR,
          {
            name: 'Vercel',
            transport: 'stdio',
            ...ours,
            toolPolicy: KIT_1.toolPolicy,
          },
        ]);
      });
    });
  });
});
