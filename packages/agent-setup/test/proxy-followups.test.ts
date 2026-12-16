import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  applySetupPlan,
  buildSetupPlan,
  FX_PROXY_KEY_FILE,
  getAgentById,
  parseJsonc,
  planProxy,
  PROXY_TOKEN_COMMAND,
  PROXY_TOKEN_FILE,
  proxyMcpFileChanges,
  type ProxyPlanResult,
  type SetupPlan,
} from '../src';
import { desktopCodex } from './desktop-1-kit';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-proxy-followups-'));
  for (const name of [
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'PI_CODING_AGENT_DIR',
    'XDG_CONFIG_HOME',
    'AI_GATEWAY_API_KEY',
    'KIMI_SHARE_DIR',
    'OPENHANDS_PERSISTENCE_DIR',
    'FX_HOME',
  ]) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('SHELL', '/bin/zsh');
  vi.stubEnv('ZDOTDIR', '');
});

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(home, { recursive: true, force: true });
});

const ROOT = 'http://127.0.0.1:7396';
const OLD_ROOT = 'http://127.0.0.1:7384';
const MAC = 'bWFkZS11cC10b2tlbi1mb3ItdGVzdHMx';
const tokenOf = (agent: string) => `vgl_${agent}_${MAC}`;
const KEY = 'vck_made_up_key_0123456789abcdef';
const LMSTUDIO = 'http://localhost:1234/v1';

async function file(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
  return path;
}

function planned(result: ProxyPlanResult) {
  if (result.status !== 'planned') {
    throw new Error(`expected a plan, got ${result.code}`);
  }
  return result.plan;
}

const move = async (agentId: string) =>
  planned(
    await planProxy(agentId, { home, baseUrl: ROOT, token: tokenOf(agentId) })
  );

function next(plan: SetupPlan, path: string): string | null {
  const change = plan.changes.find(c => c.path === path);
  if (!change) throw new Error(`no change for ${path}`);
  return change.next;
}

/** Key mode, as `vercel ai-gateway setup` or Desktop 1.0 runs it, with the key in the file. */
const keyMode = (agentId: string, useKeychain = false) =>
  buildSetupPlan([getAgentById(agentId)!], {
    apiKey: KEY,
    home,
    useKeychain,
    shellRcOverride: join(home, '.zshrc'),
  });

describe("a loopback provider that is not the proxy stays the person's", () => {
  it('ZCode: an LM Studio entry is left alone, and the gateway entry is set up beside it', async () => {
    const path = await file(
      join(home, '.zcode', 'v2', 'config.json'),
      JSON.stringify({
        provider: {
          lmstudio: {
            kind: 'openai-compatible',
            name: 'LM Studio',
            options: { baseURL: LMSTUDIO, apiKey: 'lm-studio' },
            models: { 'qwen/qwen3-coder': { name: 'Qwen3 Coder' } },
          },
        },
      })
    );
    const config = JSON.parse(next(await move('zcode'), path) ?? '');
    expect(config.provider.lmstudio.options).toEqual({
      baseURL: LMSTUDIO,
      apiKey: 'lm-studio',
    });
    const gateway = Object.values(config.provider).find(
      entry =>
        (entry as { options?: { baseURL?: string } }).options?.baseURL ===
        `${ROOT}/coding-agent/v1`
    ) as { options: { apiKey: string } } | undefined;
    expect(gateway?.options.apiKey).toBe(tokenOf('zcode'));
  });

  it('ZCode: an entry a move pointed at a proxy on another port is repointed, known by its token', async () => {
    const path = await file(
      join(home, '.zcode', 'v2', 'config.json'),
      JSON.stringify({
        provider: {
          mine: {
            kind: 'openai-compatible',
            options: {
              baseURL: `${OLD_ROOT}/coding-agent/v1`,
              apiKey: tokenOf('zcode'),
            },
            models: { 'openai/gpt-5': {} },
          },
        },
      })
    );
    const config = JSON.parse(next(await move('zcode'), path) ?? '');
    expect(config.provider.mine.options.baseURL).toBe(
      `${ROOT}/coding-agent/v1`
    );
    expect(Object.keys(config.provider)).toEqual(['mine']);
  });

  it('OpenHands: an LLM at Ollama is set up afresh on the gateway, not repointed with its local model', async () => {
    const path = await file(
      join(home, '.openhands', 'agent_settings.json'),
      JSON.stringify({
        llm: {
          model: 'ollama/qwen3-coder',
          base_url: 'http://localhost:11434',
          api_key: 'ollama',
        },
      })
    );
    const llm = JSON.parse(next(await move('openhands'), path) ?? '').llm;
    expect(llm.base_url).toBe(`${ROOT}/coding-agent/v1`);
    expect(llm.api_key).toBe(tokenOf('openhands'));
    expect(llm.model).not.toBe('ollama/qwen3-coder');
  });

  it("OpenHands: an LLM on this proxy's port is repointed and keeps its model", async () => {
    const path = await file(
      join(home, '.openhands', 'agent_settings.json'),
      JSON.stringify({
        llm: {
          model: 'openai/anthropic/claude-sonnet-4.5',
          base_url: `${ROOT}/coding-agent/v1`,
          api_key: 'something-else',
        },
      })
    );
    const llm = JSON.parse(next(await move('openhands'), path) ?? '').llm;
    expect(llm.model).toBe('openai/anthropic/claude-sonnet-4.5');
    expect(llm.api_key).toBe(tokenOf('openhands'));
  });

  it('OpenHands leaves a separately configured local condenser untouched', async () => {
    const condenser = {
      llm: { model: 'openai/local', base_url: LMSTUDIO, api_key: 'fixture' },
    };
    const path = join(home, '.openhands', 'agent_settings.json');
    await file(
      path,
      JSON.stringify({
        llm: {
          model: 'openai/my-model',
          base_url: 'https://ai-gateway.vercel.sh/v1',
        },
        condenser,
      })
    );
    expect(
      JSON.parse(next(await move('openhands'), path) ?? '').condenser
    ).toEqual(condenser);
  });
});

describe('a file the plan cannot write', () => {
  it('refuses apply if a higher-priority OpenCode config appears after preview', async () => {
    const dir = join(home, '.config', 'opencode');
    const plan = await move('opencode');
    await file(
      join(dir, 'opencode.jsonc'),
      JSON.stringify({
        provider: {
          vercel: { options: { baseURL: 'https://example.com/v1' } },
        },
      })
    );
    await expect(
      applySetupPlan(plan, { overwriteConflicts: true })
    ).rejects.toThrow(/changed since the plan/);
    await expect(
      readFile(join(dir, 'opencode.json'), 'utf8')
    ).rejects.toThrow();
  });

  it('refuses the move, quoting nothing, instead of planning the other files', async () => {
    await file(join(home, '.pi', 'agent', 'auth.json'), '{ not json');
    const result = await planProxy('pi', {
      home,
      baseUrl: ROOT,
      token: tokenOf('pi'),
    });
    expect(result).toMatchObject({ status: 'refused', code: 'unwritable' });
    expect(JSON.stringify(result)).not.toContain(tokenOf('pi'));
  });

  it('refuses the move when an extra change (the kit entry) is the one that fails', async () => {
    const kit = proxyMcpFileChanges('claude-code', {
      home,
      baseUrl: ROOT,
      token: tokenOf('claude-code'),
    });
    if (kit.status !== 'planned') throw new Error('expected a kit plan');
    await file(join(home, '.claude.json'), '{ "mcpServers": ');
    const result = await planProxy('claude-code', {
      home,
      baseUrl: ROOT,
      token: tokenOf('claude-code'),
      extraChanges: kit.changes,
    });
    expect(result).toMatchObject({ status: 'refused', code: 'unwritable' });
  });
});

describe('the endpoint read back from the planned files', () => {
  it('is checked: a plan that would not point the agent at the proxy throws, as a bug', async () => {
    const proxy = getAgentById('pi')!.proxy!;
    if (proxy.kind !== 'files') throw new Error('expected files');
    vi.spyOn(proxy, 'endpoint').mockReturnValue('https://ai-gateway.vercel.sh');
    await expect(move('pi')).rejects.toThrow(/does not point it at the proxy/);
  });
});

describe('Pi models with a base URL of their own', () => {
  const models = () => join(home, '.pi', 'agent', 'models.json');
  const seeded = {
    providers: {
      'vercel-ai-gateway': {
        models: [
          { id: 'anthropic/claude-sonnet-4.5' },
          { id: 'openai/gpt-5', baseUrl: 'https://ai-gateway.vercel.sh/v1' },
          { id: 'mine/local', baseUrl: LMSTUDIO },
        ],
      },
    },
  };

  it('a move repoints the ones at AI Gateway to the proxy, with their path, and leaves the rest', async () => {
    await file(models(), JSON.stringify(seeded, null, 2));
    const moved = JSON.parse(next(await move('pi'), models()) ?? '');
    const provider = moved.providers['vercel-ai-gateway'];
    expect(provider.baseUrl).toBe(ROOT);
    expect(provider.models.map((m: { baseUrl?: string }) => m.baseUrl)).toEqual(
      [undefined, `${ROOT}/v1`, LMSTUDIO]
    );
  });

  // A move onto another proxy port, as profiles do (7384 release, 7385 alpha).
  const moveTo = async (port: number) =>
    planned(
      await planProxy('pi', {
        home,
        baseUrl: `http://127.0.0.1:${port}`,
        token: tokenOf('pi'),
      })
    );

  it('a move to another proxy port takes the models on the old one with it', async () => {
    await file(models(), JSON.stringify(seeded, null, 2));
    await applySetupPlan(await moveTo(7384));
    const moved = JSON.parse(next(await moveTo(7385), models()) ?? '');
    const provider = moved.providers['vercel-ai-gateway'];
    expect(provider.baseUrl).toBe('http://127.0.0.1:7385');
    expect(provider.models.map((m: { baseUrl?: string }) => m.baseUrl)).toEqual(
      [undefined, 'http://127.0.0.1:7385/v1', LMSTUDIO]
    );
  });

  it.each([
    4000, 7384,
  ])('key mode leaves the user’s local server on port %d alone', async port => {
    const own = {
      providers: {
        'vercel-ai-gateway': {
          baseUrl: `http://127.0.0.1:${port}`,
          models: [
            { id: 'openai/gpt-5', baseUrl: `http://127.0.0.1:${port}/v1` },
          ],
        },
      },
    };
    const text = `${JSON.stringify(own, null, 2)}\n`;
    await file(models(), text);
    await applySetupPlan(await keyMode('pi'));
    expect(await readFile(models(), 'utf8')).toBe(text);
  });

  it.each([
    7384, 7396,
  ])('key mode cleans up a real move on port %d but creates no models.json', async port => {
    await file(models(), JSON.stringify(seeded, null, 2));
    const moved = await moveTo(port);
    await applySetupPlan(moved);
    await applySetupPlan(await keyMode('pi'));
    const after = JSON.parse(await readFile(models(), 'utf8'));
    const provider = after.providers['vercel-ai-gateway'];
    expect(provider.baseUrl).toBeUndefined();
    expect(provider.models.map((m: { baseUrl?: string }) => m.baseUrl)).toEqual(
      [undefined, 'https://ai-gateway.vercel.sh/v1', LMSTUDIO]
    );
    expect(
      await readFile(join(home, '.pi', 'agent', 'auth.json'), 'utf8')
    ).not.toContain('vgl_');

    await rm(models());
    await applySetupPlan(await keyMode('pi'));
    await expect(readFile(models(), 'utf8')).rejects.toThrow();
  });

  it('key mode that stopped after its first write still cleans up when it runs again', async () => {
    await file(models(), JSON.stringify(seeded, null, 2));
    await applySetupPlan(await moveTo(7396));
    // A run that wrote only its first change, then failed.
    const [first] = (await keyMode('pi')).changes;
    await writeFile(first.path, first.next ?? '');
    await applySetupPlan(await keyMode('pi'));
    const after = JSON.parse(await readFile(models(), 'utf8'));
    const provider = after.providers['vercel-ai-gateway'];
    expect(provider.baseUrl).toBeUndefined();
    expect(provider.models.map((m: { baseUrl?: string }) => m.baseUrl)).toEqual(
      [undefined, 'https://ai-gateway.vercel.sh/v1', LMSTUDIO]
    );
    const auth = await readFile(
      join(home, '.pi', 'agent', 'auth.json'),
      'utf8'
    );
    expect(auth).toContain(KEY);
    expect(auth).not.toContain('vgl_');
  });

  it('key mode cleans up for a host that writes each change as it plans it', async () => {
    await file(models(), JSON.stringify(seeded, null, 2));
    await applySetupPlan(await moveTo(7396));
    const { fileChanges } = getAgentById('pi')!.buildPlan({
      apiKey: KEY,
      home,
      useKeychain: false,
    });
    for (const change of fileChanges) {
      const current = await readFile(change.path, 'utf8').catch(() => null);
      const next = change.transform(current);
      if (next !== null) await writeFile(change.path, next);
    }
    const after = JSON.parse(await readFile(models(), 'utf8'));
    expect(after.providers['vercel-ai-gateway'].baseUrl).toBeUndefined();
  });
});

describe('key mode after a move', () => {
  const itCodexMove = it.skipIf(process.platform === 'win32');
  itCodexMove.each([
    ['the key in a shell variable', false],
    ["the Keychain's auth command", true],
  ])(
    "Codex: the move's auth command and token go, and the provider reads %s",
    async (_name, keychain) => {
      const path = join(home, '.codex', 'config.toml');
      await applySetupPlan(await move('codex'));
      expect(await readFile(path, 'utf8')).toContain(PROXY_TOKEN_COMMAND);
      await applySetupPlan(
        await buildSetupPlan([getAgentById('codex')!], {
          apiKey: KEY,
          home,
          useKeychain: keychain,
          keychainCommands: keychain,
          shellRcOverride: join(home, '.zshrc'),
        })
      );
      const text = await readFile(path, 'utf8');
      expect(text).not.toContain('vgl_');
      expect(text).not.toContain(PROXY_TOKEN_COMMAND);
      // The move's token file is emptied: a plan can't delete it.
      expect(
        await readFile(join(home, '.codex', PROXY_TOKEN_FILE), 'utf8')
      ).toBe('');
      const provider = (
        parseToml(text) as {
          model_providers: Record<string, Record<string, unknown>>;
        }
      ).model_providers.vercel;
      expect(provider.base_url).toMatch(/^https:\/\/ai-gateway\.vercel\.sh/);
      expect(provider).not.toHaveProperty('experimental_bearer_token');
      if (keychain) {
        expect(provider).not.toHaveProperty('env_key');
        expect(provider.auth).toMatchObject({ command: '/usr/bin/security' });
      } else {
        expect(provider).not.toHaveProperty('auth');
        expect(provider.env_key).toBe('AI_GATEWAY_API_KEY');
      }
    }
  );

  itCodexMove(
    "Codex: 0.2.0-proxy.4's echo of the token goes in key mode, and a new move reads the token file",
    async () => {
      const path = join(home, '.codex', 'config.toml');
      const echoed = `model_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "${ROOT}/codex/v1"\nwire_api = "responses"\n\n[model_providers.vercel.auth]\ncommand = "/bin/echo"\nargs = ["${tokenOf('codex')}"]\n`;
      await file(path, echoed);
      const moved = await move('codex');
      const text = next(moved, path) ?? '';
      expect(text).not.toContain('vgl_');
      expect(text).toContain(`command = "${PROXY_TOKEN_COMMAND}"`);
      await file(path, echoed);
      await applySetupPlan(await keyMode('codex'));
      const keyed = await readFile(path, 'utf8');
      expect(keyed).not.toContain('vgl_');
      expect(keyed).not.toContain('/bin/echo');
      expect(keyed).toContain('env_key');
    }
  );

  it("Codex: an older move's experimental_bearer_token goes too", async () => {
    const path = await file(
      join(home, '.codex', 'config.toml'),
      `model_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "${ROOT}/codex/v1"\nwire_api = "responses"\nexperimental_bearer_token = "${tokenOf('codex')}"\n`
    );
    await applySetupPlan(await keyMode('codex'));
    const text = await readFile(path, 'utf8');
    expect(text).not.toContain('vgl_');
    expect(text).not.toContain('experimental_bearer_token');
  });

  it("OpenCode: the move's base URL and token go, in either shape and either file", async () => {
    const dir = join(home, '.config', 'opencode');
    const json = await file(
      join(dir, 'opencode.json'),
      JSON.stringify({ providers: { vercel: { settings: {} } } }, null, 2)
    );
    await applySetupPlan(await move('opencode'));
    expect(await readFile(json, 'utf8')).toContain('vgl_');
    for (const useKeychain of [true, false]) {
      await applySetupPlan(await keyMode('opencode', useKeychain));
      const text = await readFile(json, 'utf8');
      expect(text).not.toContain('vgl_');
      expect(text).not.toContain(ROOT);
    }
  });

  it("OpenCode: a loopback baseURL of the person's own, with no local token, stays", async () => {
    const json = await file(
      join(home, '.config', 'opencode', 'opencode.json'),
      JSON.stringify(
        {
          provider: {
            vercel: { options: { baseURL: 'http://localhost:4000/v1' } },
          },
        },
        null,
        2
      )
    );
    await applySetupPlan(await keyMode('opencode'));
    const after = parseJsonc(await readFile(json, 'utf8')) as {
      provider: { vercel: { options: Record<string, string> } };
    };
    expect(after.provider.vercel.options).toEqual({
      baseURL: 'http://localhost:4000/v1',
      apiKey: KEY,
    });
  });

  describe.skipIf(process.platform === 'win32')('fx', () => {
    const settings = () => join(home, '.fx', 'settings.json');
    const keyFile = () => join(home, '.fx', FX_PROXY_KEY_FILE);
    const keyMode = async () =>
      applySetupPlan(
        await buildSetupPlan([getAgentById('fx')!], {
          apiKey: KEY,
          home,
          useKeychain: false,
          shellRcOverride: join(home, '.zshrc'),
        })
      );

    it("the move's endpoint goes and its key file is emptied, so the key takes effect; the rest stays", async () => {
      await file(
        settings(),
        '{\n  "model": "some/model",\n  "permission_mode": "auto"\n}\n'
      );
      await applySetupPlan(await move('fx'));
      expect(
        JSON.parse(await readFile(settings(), 'utf8')).gateway_endpoint
      ).toEqual({ base_url: ROOT, key_file: FX_PROXY_KEY_FILE });
      // fx saves its own settings after the move, such as a model picked with /model.
      const rewritten = JSON.parse(await readFile(settings(), 'utf8'));
      rewritten.models = { gateway: 'another/model' };
      await writeFile(settings(), `${JSON.stringify(rewritten, null, 2)}\n`);

      await keyMode();
      const text = await readFile(settings(), 'utf8');
      expect(JSON.parse(text)).toEqual({
        model: 'some/model',
        permission_mode: 'auto',
        models: { gateway: 'another/model' },
        credential_source: 'ai_gateway_api_key',
      });
      expect(text).not.toContain('vgl_');
      // A plan can't delete it, as Codex's token file.
      expect(await readFile(keyFile(), 'utf8')).toBe('');

      // Run again: nothing left to change.
      const again = await buildSetupPlan([getAgentById('fx')!], {
        apiKey: KEY,
        home,
        useKeychain: false,
        shellRcOverride: join(home, '.zshrc'),
      });
      expect(
        again.changes
          .filter(c => c.path.startsWith(join(home, '.fx')))
          .map(c => c.status)
      ).toEqual(['unchanged', 'unchanged']);
    });

    it('leaves a gateway_endpoint that names another key file, and creates no key file', async () => {
      const mine = {
        base_url: 'http://127.0.0.1:8787',
        key_file: 'my-gateway.key',
      };
      await file(
        settings(),
        `${JSON.stringify({ model: 'some/model', gateway_endpoint: mine }, null, 2)}\n`
      );
      await file(join(home, '.fx', 'my-gateway.key'), 'their-key\n');
      await keyMode();
      expect(JSON.parse(await readFile(settings(), 'utf8'))).toEqual({
        model: 'some/model',
        gateway_endpoint: mine,
        credential_source: 'ai_gateway_api_key',
      });
      expect(await readFile(join(home, '.fx', 'my-gateway.key'), 'utf8')).toBe(
        'their-key\n'
      );
      await expect(readFile(keyFile(), 'utf8')).rejects.toThrow();
    });
  });
});

describe.skipIf(process.platform === 'win32')(
  'a move with Kit, then Desktop 1.0 setting Codex up again',
  () => {
    it('leaves valid TOML and no local token anywhere, given key mode that cleans up after a move', async () => {
      const path = await file(
        join(home, '.codex', 'config.toml'),
        'model = "gpt-5"\n'
      );
      const kit = proxyMcpFileChanges('codex', {
        home,
        baseUrl: ROOT,
        token: tokenOf('codex'),
      });
      if (kit.status !== 'planned') throw new Error('expected a kit plan');
      const moved = planned(
        await planProxy('codex', {
          home,
          baseUrl: ROOT,
          token: tokenOf('codex'),
          extraChanges: kit.changes,
        })
      );
      const written = next(moved, path) ?? '';
      expect(written).toContain('# >>> kit-mcp >>>');
      await applySetupPlan(moved);
      // 1.0's Set Up: its Kit writer, then key mode.
      await writeFile(path, desktopCodex(await readFile(path, 'utf8')));
      await applySetupPlan(await keyMode('codex', true));
      const text = await readFile(path, 'utf8');
      expect(text).not.toContain('vgl_');
      expect(parseToml(text)).toMatchObject({
        model: 'gpt-5',
        model_provider: 'vercel',
        mcp_servers: { kit: { command: expect.any(String) } },
      });
    });
  }
);

describe.skipIf(process.platform === 'win32')(
  "the person's comments in Codex's config",
  () => {
    it("survive a move and the proxy's Kit entry, with 1.0's markers", async () => {
      const path = await file(
        join(home, '.codex', 'config.toml'),
        desktopCodex(
          '# mine\nmodel = "gpt-5"\nnotify = ["n", "turn-ended"] # keep\n\n[mcp_servers.other]\ncommand = "o"\n'
        )
      );
      await applySetupPlan(await move('codex'));
      let text = await readFile(path, 'utf8');
      expect(text).toContain('# mine');
      expect(text).toContain('notify = ["n", "turn-ended"] # keep');
      expect(text.match(/kit-mcp/g)).toHaveLength(2);
      const kit = proxyMcpFileChanges('codex', {
        home,
        baseUrl: ROOT,
        token: tokenOf('codex'),
      });
      if (kit.status !== 'planned') throw new Error(kit.status);
      await applySetupPlan(
        await buildSetupPlan(
          [],
          { apiKey: KEY, home, useKeychain: false },
          [],
          {
            extraChanges: kit.changes,
          }
        )
      );
      text = await readFile(path, 'utf8');
      expect(text).toContain('# mine');
      expect(text).toContain('notify = ["n", "turn-ended"] # keep');
      expect(text.match(/kit-mcp/g)).toHaveLength(2);
      expect(parseToml(text)).toMatchObject({
        mcp_servers: { other: { command: 'o' }, kit: { url: `${ROOT}/mcp` } },
      });
    });
  }
);

describe.skipIf(process.platform === 'win32')(
  'Codex: requires_openai_auth, which Codex refuses beside an auth command',
  () => {
    const base = `model_provider = "vercel"\n\n[model_providers.vercel]\nname = "Vercel AI Gateway"\nbase_url = "https://ai-gateway.vercel.sh/codex/v1"\nwire_api = "responses"\nrequires_openai_auth = true\n`;
    const provider = (text: string) =>
      (
        parseToml(text) as {
          model_providers: Record<string, Record<string, unknown>>;
        }
      ).model_providers.vercel;

    it('goes with a move, and with key mode when it writes the Keychain command', async () => {
      const path = await file(join(home, '.codex', 'config.toml'), base);
      const moved = provider(next(await move('codex'), path) ?? '');
      expect(moved).not.toHaveProperty('requires_openai_auth');
      expect(moved.auth).toMatchObject({ command: PROXY_TOKEN_COMMAND });
      const keychain = await buildSetupPlan([getAgentById('codex')!], {
        apiKey: KEY,
        home,
        useKeychain: true,
        keychainCommands: true,
        shellRcOverride: join(home, '.zshrc'),
      });
      const keyed = provider(next(keychain, path) ?? '');
      expect(keyed).not.toHaveProperty('requires_openai_auth');
      expect(keyed.auth).toMatchObject({ command: '/usr/bin/security' });
      // With a shell variable instead, no auth command is written, so it stays.
      expect(provider(next(await keyMode('codex'), path) ?? '')).toHaveProperty(
        'requires_openai_auth',
        true
      );
    });
  }
);

describe('Claude Code: a cloud provider in the shell', () => {
  it('is named in a note, since a move only sees the settings file', async () => {
    const notes = JSON.stringify((await move('claude-code')).notes);
    expect(notes).toContain('CLAUDE_CODE_USE_BEDROCK');
    expect(notes).toContain('Unset them where Claude Code runs');
  });
});
