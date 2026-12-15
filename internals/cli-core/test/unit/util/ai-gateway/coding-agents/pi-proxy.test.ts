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
import { pi } from '../../../../../src/util/ai-gateway/coding-agents/agents/pi';
import {
  applyPlan,
  buildSetupPlan,
} from '../../../../../src/util/ai-gateway/coding-agents/apply';
import { KEY_PLACEHOLDER } from '../../../../../src/util/ai-gateway/coding-agents/gateway';

describe('Pi gateway config after a Desktop proxy move', () => {
  const token = `vgl_pi_${'a'.repeat(32)}`;
  const apiKey = 'vck_made_up_key_0123456789abcdef';
  const lmStudio = 'http://localhost:1234/v1';

  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'vc-pi-proxy-'));
    vi.stubEnv('PI_CODING_AGENT_DIR', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const authPath = () => join(home, '.pi', 'agent', 'auth.json');
  const modelsPath = () => join(home, '.pi', 'agent', 'models.json');

  async function writeFixture(path: string, content: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
    return path;
  }

  async function seedMove(port: number) {
    const origin = `http://127.0.0.1:${port}`;
    await writeFixture(
      authPath(),
      `${JSON.stringify(
        { 'vercel-ai-gateway': { type: 'api_key', key: token } },
        null,
        2
      )}\n`
    );
    await writeFixture(
      modelsPath(),
      `${JSON.stringify(
        {
          providers: {
            'vercel-ai-gateway': {
              baseUrl: origin,
              models: [
                { id: 'anthropic/claude-sonnet-4.5' },
                { id: 'openai/gpt-5', baseUrl: `${origin}/v1` },
                { id: 'mine/local', baseUrl: lmStudio },
              ],
            },
          },
        },
        null,
        2
      )}\n`
    );
  }

  it.each([
    [7384, false],
    [7384, true],
    [7396, false],
    [7396, true],
  ])('cleans up a move on port %d (useKeychain=%s) and restores AI Gateway', async (port, useKeychain) => {
    await seedMove(port);

    const plan = await buildSetupPlan([pi], { home, apiKey, useKeychain });
    // models.json is always planned and written before auth.json.
    expect(plan.changes.map(c => c.path)).toEqual([modelsPath(), authPath()]);

    await applyPlan(plan, { backup: false });

    const models = JSON.parse(await readFile(modelsPath(), 'utf8'));
    const provider = models.providers['vercel-ai-gateway'];
    expect(provider.baseUrl).toBeUndefined();
    expect(provider.models.map((m: { baseUrl?: string }) => m.baseUrl)).toEqual(
      [undefined, 'https://ai-gateway.vercel.sh/v1', lmStudio]
    );

    const authText = await readFile(authPath(), 'utf8');
    expect(authText).not.toContain('vgl_');
    expect(JSON.parse(authText)['vercel-ai-gateway']).toEqual({
      type: 'api_key',
      key: apiKey,
    });
    if (process.platform !== 'win32') {
      expect((await stat(authPath())).mode & 0o777).toBe(0o600);
    }

    // Idempotent on re-run.
    const rerun = await buildSetupPlan([pi], { home, apiKey, useKeychain });
    expect(rerun.changes.every(c => c.status === 'unchanged')).toBe(true);
  });

  it('finishes cleanup on a retry after a run that stopped after writing models.json', async () => {
    await seedMove(7384);

    // Simulate a run that wrote only its first change (models.json) and stopped.
    const firstPlan = await buildSetupPlan([pi], {
      home,
      apiKey,
      useKeychain: false,
    });
    const [first] = firstPlan.changes;
    expect(first.path).toBe(modelsPath());
    await writeFile(first.path, first.next ?? '', 'utf8');

    // Preflight without --key must still see auth.json needs updating (not treat vgl_ as a stored key).
    const preflight = await buildSetupPlan([pi], {
      home,
      apiKey: KEY_PLACEHOLDER,
      useKeychain: false,
    });
    const authPreflight = preflight.changes.find(c => c.path === authPath());
    expect(authPreflight?.status).toBe('update');

    // Re-running finishes replacing auth.json while keeping models.json clean.
    await applyPlan(
      await buildSetupPlan([pi], { home, apiKey, useKeychain: false }),
      { backup: false }
    );
    const models = JSON.parse(await readFile(modelsPath(), 'utf8'));
    expect(models.providers['vercel-ai-gateway'].baseUrl).toBeUndefined();
    const auth = await readFile(authPath(), 'utf8');
    expect(auth).toContain(apiKey);
    expect(auth).not.toContain('vgl_');
  });

  it('cleans up models.json when a caller writes each change as it plans it', async () => {
    await seedMove(7396);
    const { fileChanges } = pi.buildPlan({
      home,
      apiKey,
      useKeychain: false,
    });
    for (const change of fileChanges) {
      const current = await readFile(change.path, 'utf8').catch(() => null);
      const next = change.transform(current);
      if (next !== null) {
        await writeFile(change.path, next, 'utf8');
      }
    }
    const models = JSON.parse(await readFile(modelsPath(), 'utf8'));
    expect(models.providers['vercel-ai-gateway'].baseUrl).toBeUndefined();
  });

  it('does not create models.json when none exists', async () => {
    const plan = await buildSetupPlan([pi], {
      home,
      apiKey,
      useKeychain: false,
    });
    expect(plan.changes.find(c => c.path === modelsPath())).toBeUndefined();
    await applyPlan(plan, { backup: false });
    await expect(readFile(modelsPath(), 'utf8')).rejects.toThrow();
  });

  it.each([
    4000, 7384,
  ])('leaves a user-configured loopback server on port %d alone without a Pi local token', async port => {
    const own = `${JSON.stringify(
      {
        providers: {
          'vercel-ai-gateway': {
            baseUrl: `http://127.0.0.1:${port}`,
            models: [
              {
                id: 'openai/gpt-5',
                baseUrl: `http://127.0.0.1:${port}/v1`,
              },
            ],
          },
        },
      },
      null,
      2
    )}\n`;
    await writeFixture(modelsPath(), own);

    await applyPlan(
      await buildSetupPlan([pi], { home, apiKey, useKeychain: false }),
      { backup: false }
    );
    expect(await readFile(modelsPath(), 'utf8')).toBe(own);
  });

  it('leaves a non-root loopback baseUrl untouched even when auth.json holds a local token', async () => {
    await writeFixture(
      authPath(),
      JSON.stringify({ 'vercel-ai-gateway': { type: 'api_key', key: token } })
    );
    const custom = `${JSON.stringify(
      {
        providers: {
          'vercel-ai-gateway': {
            baseUrl: 'http://127.0.0.1:7384/custom-route',
          },
        },
      },
      null,
      2
    )}\n`;
    await writeFixture(modelsPath(), custom);

    await applyPlan(
      await buildSetupPlan([pi], { home, apiKey, useKeychain: false }),
      { backup: false }
    );
    expect(await readFile(modelsPath(), 'utf8')).toBe(custom);
  });
});
