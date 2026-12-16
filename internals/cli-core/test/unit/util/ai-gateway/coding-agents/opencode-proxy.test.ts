import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { opencode } from '../../../../../src/util/ai-gateway/coding-agents/agents/opencode';
import {
  applyPlan,
  buildSetupPlan,
} from '../../../../../src/util/ai-gateway/coding-agents/apply';
import { parseJsonc } from '../../../../../src/util/ai-gateway/coding-agents/config-files';
import { KEY_PLACEHOLDER } from '../../../../../src/util/ai-gateway/coding-agents/gateway';

describe('OpenCode gateway config after a Desktop proxy move', () => {
  const proxyRoot = 'http://127.0.0.1:7384';
  const token = `vgl_opencode_${'a'.repeat(32)}`;
  const apiKey = 'vck_made_up_key_0123456789abcdef';

  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'vc-opencode-proxy-'));
    vi.stubEnv('XDG_CONFIG_HOME', '');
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

  const v1Move = () =>
    JSON.stringify(
      {
        provider: {
          vercel: {
            options: {
              baseURL: `${proxyRoot}/v1`,
              apiKey: token,
            },
          },
        },
        model: 'vercel/anthropic/claude-sonnet-4.5',
      },
      null,
      2
    );

  const v2Move = () =>
    JSON.stringify(
      {
        providers: {
          vercel: {
            settings: {
              baseURL: `${proxyRoot}/v1`,
              apiKey: token,
            },
          },
        },
        model: 'vercel/anthropic/claude-sonnet-4.5',
      },
      null,
      2
    );

  it.each([
    ['V1 shape', 'opencode.json', v1Move, false],
    ['V1 shape', 'opencode.json', v1Move, true],
    ['V2 shape', 'opencode.json', v2Move, false],
    ['V2 shape', 'opencode.json', v2Move, true],
    ['V1 shape', 'opencode.jsonc', v1Move, false],
    ['V1 shape', 'opencode.jsonc', v1Move, true],
    ['V2 shape', 'opencode.jsonc', v2Move, false],
    ['V2 shape', 'opencode.jsonc', v2Move, true],
  ])('cleans %s in %s (useKeychain=%s) and writes to the file OpenCode reads', async (_shape, filename, makeContent, useKeychain) => {
    const dir = join(home, '.config', 'opencode');
    const target = await writeFixture(join(dir, filename), makeContent());
    const other = join(
      dir,
      filename === 'opencode.json' ? 'opencode.jsonc' : 'opencode.json'
    );
    const rcPath = join(home, '.zshrc');

    expect(await opencode.detect(home)).toBe(true);
    expect(opencode.configPath({ home, apiKey })).toBe(target);

    const plan = await buildSetupPlan([opencode], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    // The non-existent sibling config file must not be planned or created.
    expect(plan.changes.find(c => c.path === other)).toBeUndefined();
    await applyPlan(plan, { backup: false });
    await expect(readFile(other, 'utf8')).rejects.toThrow();

    const text = await readFile(target, 'utf8');
    expect(text).not.toContain('vgl_');
    expect(text).not.toContain(proxyRoot);
    const doc = parseJsonc(text) as {
      model?: string;
      provider?: { vercel?: { options?: Record<string, unknown> } };
      providers?: { vercel?: { settings?: Record<string, unknown> } };
    };
    expect(doc.model).toBe('vercel/anthropic/claude-sonnet-4.5');
    expect(doc.provider?.vercel?.options?.baseURL).toBeUndefined();
    expect(doc.providers?.vercel?.settings?.baseURL).toBeUndefined();
    expect(doc.providers?.vercel?.settings?.apiKey).toBeUndefined();

    if (useKeychain) {
      expect(doc.provider?.vercel?.options?.apiKey).toBeUndefined();
      const rc = await readFile(rcPath, 'utf8');
      expect(rc).toContain('export AI_GATEWAY_API_KEY=');
      expect(rc).toContain('security find-generic-password');
      expect(rc).not.toContain(apiKey);
    } else {
      expect(doc.provider?.vercel?.options?.apiKey).toBe(apiKey);
    }

    // Idempotent on re-run.
    const rerun = await buildSetupPlan([opencode], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    expect(rerun.changes.every(c => c.status === 'unchanged')).toBe(true);
  });

  it('preserves comments and trailing commas when editing opencode.jsonc', async () => {
    const jsonc = await writeFixture(
      join(home, '.config', 'opencode', 'opencode.jsonc'),
      [
        '{',
        '  // User comment stays',
        '  "provider": {',
        '    "vercel": {',
        '      "options": {',
        `        "baseURL": "${proxyRoot}/v1",`,
        `        "apiKey": "${token}",`,
        '      },',
        '    },',
        '  },',
        '}',
        '',
      ].join('\n')
    );

    const plan = await buildSetupPlan([opencode], {
      home,
      apiKey,
      useKeychain: false,
    });
    await applyPlan(plan, { backup: false });

    const text = await readFile(jsonc, 'utf8');
    expect(text).toContain('// User comment stays');
    expect(text).not.toContain('vgl_');
    expect(text).not.toContain(proxyRoot);
    const doc = parseJsonc(text) as {
      provider: { vercel: { options: Record<string, unknown> } };
    };
    expect(doc.provider.vercel.options).toEqual({ apiKey });
  });

  it.each([
    false,
    true,
  ])('cleans proxy leftovers from opencode.jsonc when both files exist (useKeychain=%s)', async useKeychain => {
    const dir = join(home, '.config', 'opencode');
    const json = await writeFixture(join(dir, 'opencode.json'), '{}\n');
    const jsonc = await writeFixture(join(dir, 'opencode.jsonc'), v1Move());
    const rcPath = join(home, '.zshrc');

    const plan = await buildSetupPlan([opencode], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    await applyPlan(plan, { backup: false });

    const jsoncText = await readFile(jsonc, 'utf8');
    expect(jsoncText).not.toContain('vgl_');
    expect(jsoncText).not.toContain(proxyRoot);
    const jsoncDoc = parseJsonc(jsoncText) as {
      model?: string;
      provider?: { vercel?: { options?: Record<string, unknown> } };
    };
    expect(jsoncDoc.model).toBe('vercel/anthropic/claude-sonnet-4.5');
    expect(jsoncDoc.provider?.vercel?.options?.baseURL).toBeUndefined();
    expect(jsoncDoc.provider?.vercel?.options?.apiKey).toBeUndefined();

    const jsonDoc = parseJsonc(await readFile(json, 'utf8')) as {
      provider?: { vercel?: { options?: Record<string, unknown> } };
    };
    if (useKeychain) {
      expect(jsonDoc.provider?.vercel?.options?.apiKey).toBeUndefined();
    } else {
      expect(jsonDoc.provider?.vercel?.options?.apiKey).toBe(apiKey);
    }
  });

  it('keeps a user-configured loopback baseURL when no local token is present', async () => {
    const json = await writeFixture(
      join(home, '.config', 'opencode', 'opencode.json'),
      JSON.stringify(
        {
          provider: {
            vercel: {
              options: {
                baseURL: 'http://localhost:4000/v1',
              },
            },
          },
        },
        null,
        2
      )
    );

    const plan = await buildSetupPlan([opencode], {
      home,
      apiKey,
      useKeychain: false,
    });
    await applyPlan(plan, { backup: false });

    const doc = parseJsonc(await readFile(json, 'utf8')) as {
      provider: { vercel: { options: Record<string, unknown> } };
    };
    expect(doc.provider.vercel.options).toEqual({
      baseURL: 'http://localhost:4000/v1',
      apiKey,
    });
  });

  it('does not treat a local token as an already-configured AI Gateway key during preflight', async () => {
    await writeFixture(
      join(home, '.config', 'opencode', 'opencode.json'),
      JSON.stringify(
        {
          provider: {
            vercel: {
              options: {
                apiKey: token,
              },
            },
          },
        },
        null,
        2
      )
    );

    const preflight = await buildSetupPlan([opencode], {
      home,
      apiKey: KEY_PLACEHOLDER,
      useKeychain: false,
    });
    expect(preflight.changes[0].status).toBe('update');
  });
});
