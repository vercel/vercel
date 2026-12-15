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
import { parse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  codex,
  PROXY_TOKEN_FILE,
} from '../../../../../src/util/ai-gateway/coding-agents/agents/codex';
import {
  applyPlan,
  buildSetupPlan,
} from '../../../../../src/util/ai-gateway/coding-agents/apply';
import { renderDiff } from '../../../../../src/util/ai-gateway/coding-agents/diff';

describe('Codex gateway config after a Desktop proxy move', () => {
  const exampleHome = join('example', 'home with spaces');
  const token = `vgl_codex_${'a'.repeat(32)}`;
  const apiKey = 'vck_made_up_key_0123456789abcdef';
  const { fileChanges } = codex.buildPlan({
    home: exampleHome,
    apiKey: 'fixture',
  });
  const update = fileChanges[0].transform;

  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'vc-codex-proxy-'));
    vi.stubEnv('CODEX_HOME', '');
    vi.stubEnv('SHELL', '/bin/zsh');
    vi.stubEnv('ZDOTDIR', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  async function writeFixture(path: string, content: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
    return path;
  }

  it.each([
    `\n[model_providers.vercel.auth]\ncommand = "/bin/cat"\nargs = [${JSON.stringify(join(exampleHome, '.codex', PROXY_TOKEN_FILE))}]`,
    `\n[model_providers.vercel.auth]\ncommand = "/bin/echo"\nargs = [${JSON.stringify(token)}]`,
    `experimental_bearer_token = ${JSON.stringify(token)}`,
  ])('removes only the managed proxy credential before setting env_key', credential => {
    const fixture = [
      'model_provider = "vercel"',
      'model = "openai/gpt-5"',
      '',
      '[model_providers.vercel]',
      'base_url = "http://127.0.0.1:7384/codex/v1"',
      'request_max_retries = 2',
      credential,
      '',
      '# other config stays in place',
      '[mcp_servers.docs]',
      'url = "https://example.com/mcp"',
      '',
    ].join('\n');
    const next = update(fixture)!;
    const config = parse(next);
    expect(config).toMatchObject({
      model: 'openai/gpt-5',
      model_providers: {
        vercel: {
          base_url: 'https://ai-gateway.vercel.sh/codex/v1',
          env_key: 'AI_GATEWAY_API_KEY',
          request_max_retries: 2,
        },
      },
      mcp_servers: { docs: { url: 'https://example.com/mcp' } },
    });
    expect(config).not.toHaveProperty('model_providers.vercel.auth');
    expect(config).not.toHaveProperty(
      'model_providers.vercel.experimental_bearer_token'
    );
    expect(next).toContain('# other config stays in place');
    expect(update(next)).toBe(next);
  });

  it.each([
    ['file mode', false],
    ['Keychain mode', true],
  ])('empties the local token file and points Codex at AI Gateway in %s', async (_mode, useKeychain) => {
    const configPath = join(home, '.codex', 'config.toml');
    const tokenPath = join(home, '.codex', PROXY_TOKEN_FILE);
    const rcPath = join(home, '.zshrc');
    await writeFixture(
      configPath,
      [
        'model_provider = "vercel"',
        '',
        '[model_providers.vercel]',
        'name = "Vercel AI Gateway"',
        'base_url = "http://127.0.0.1:7384/codex/v1"',
        'wire_api = "responses"',
        '',
        '[model_providers.vercel.auth]',
        'command = "/bin/cat"',
        `args = [${JSON.stringify(tokenPath)}]`,
        '',
      ].join('\n')
    );
    await writeFixture(tokenPath, `${token}\n`);

    const plan = await buildSetupPlan([codex], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    await applyPlan(plan, { backup: false });

    const configText = await readFile(configPath, 'utf8');
    expect(configText).not.toContain('vgl_');
    expect(configText).not.toContain('/bin/cat');
    expect(parse(configText)).toMatchObject({
      model_provider: 'vercel',
      model_providers: {
        vercel: {
          base_url: 'https://ai-gateway.vercel.sh/codex/v1',
          env_key: 'AI_GATEWAY_API_KEY',
          wire_api: 'responses',
        },
      },
    });
    expect(parse(configText)).not.toHaveProperty('model_providers.vercel.auth');
    expect(await readFile(tokenPath, 'utf8')).toBe('');
    if (process.platform !== 'win32') {
      expect((await stat(tokenPath)).mode & 0o777).toBe(0o600);
    }
    const rcText = await readFile(rcPath, 'utf8');
    expect(rcText).toContain('export AI_GATEWAY_API_KEY=');
    if (useKeychain) {
      expect(rcText).toContain('security find-generic-password');
      expect(rcText).not.toContain(apiKey);
    } else {
      expect(rcText).toContain(apiKey);
    }

    // Idempotent on re-run.
    const rerun = await buildSetupPlan([codex], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    expect(rerun.changes.every(c => c.status === 'unchanged')).toBe(true);
  });

  it('does not create the local token file when none exists', async () => {
    const tokenPath = join(home, '.codex', PROXY_TOKEN_FILE);
    const rcPath = join(home, '.zshrc');
    const plan = await buildSetupPlan([codex], {
      home,
      apiKey,
      useKeychain: false,
      shellRcOverride: rcPath,
    });
    expect(plan.changes.find(c => c.path === tokenPath)).toBeUndefined();
    await applyPlan(plan, { backup: false });
    await expect(readFile(tokenPath, 'utf8')).rejects.toThrow();
  });

  it('masks removed local tokens in diff previews', () => {
    const diff = renderDiff(`${token}\n`, '', { color: false });
    expect(diff).not.toContain(token);
    expect(diff).toContain('vgl_••••aaaa');
  });
});
