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
import { claudeCode } from '../../../../../src/util/ai-gateway/coding-agents/agents/claude-code';
import {
  applyPlan,
  buildSetupPlan,
} from '../../../../../src/util/ai-gateway/coding-agents/apply';

describe('Claude Code gateway config after a Desktop proxy move', () => {
  const token = `vgl_claude-code_${'a'.repeat(32)}`;
  const apiKey = 'vck_made_up_key_0123456789abcdef';

  let home: string;

  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), 'vc-claude-code-proxy-'));
    vi.stubEnv('CLAUDE_CONFIG_DIR', '');
    vi.stubEnv('SHELL', '/bin/zsh');
    vi.stubEnv('ZDOTDIR', '');
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await rm(home, { recursive: true, force: true });
  });

  const settingsPath = () => join(home, '.claude', 'settings.json');

  async function writeFixture(path: string, content: string) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, 'utf8');
    return path;
  }

  async function seedMove() {
    await writeFixture(
      settingsPath(),
      `${JSON.stringify(
        {
          theme: 'dark',
          env: {
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:7384/claude-code',
            ANTHROPIC_API_KEY: '',
            ANTHROPIC_AUTH_TOKEN: token,
            CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1',
            ENABLE_TOOL_SEARCH: 'true',
          },
        },
        null,
        2
      )}\n`
    );
  }

  it.each([
    ['file mode', false],
    ['Keychain mode', true],
  ])('cleans up a Desktop 2.0 move and points Claude Code at AI Gateway in %s', async (_mode, useKeychain) => {
    await seedMove();
    const rcPath = join(home, '.zshrc');

    const plan = await buildSetupPlan([claudeCode], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    await applyPlan(plan, { backup: false });

    const text = await readFile(settingsPath(), 'utf8');
    expect(text).not.toContain('vgl_');
    expect(text).not.toContain('127.0.0.1');
    const settings = JSON.parse(text) as {
      theme?: string;
      env: Record<string, string>;
    };
    expect(settings.theme).toBe('dark');
    expect(settings.env.ANTHROPIC_BASE_URL).toBe(
      'https://ai-gateway.vercel.sh/claude-code'
    );
    expect(settings.env.ANTHROPIC_API_KEY).toBe('');

    if (useKeychain) {
      expect(settings.env).not.toHaveProperty('ANTHROPIC_AUTH_TOKEN');
      const rc = await readFile(rcPath, 'utf8');
      expect(rc).toContain('export ANTHROPIC_AUTH_TOKEN=');
      expect(rc).toContain('security find-generic-password');
      expect(rc).not.toContain(apiKey);
    } else {
      expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe(apiKey);
      if (process.platform !== 'win32') {
        expect((await stat(settingsPath())).mode & 0o777).toBe(0o600);
      }
    }

    // Idempotent on re-run.
    const rerun = await buildSetupPlan([claudeCode], {
      home,
      apiKey,
      useKeychain,
      shellRcOverride: rcPath,
    });
    expect(rerun.changes.every(c => c.status === 'unchanged')).toBe(true);
  });

  it('in Keychain mode, leaves a non-local ANTHROPIC_AUTH_TOKEN untouched', async () => {
    await writeFixture(
      settingsPath(),
      `${JSON.stringify(
        {
          env: {
            ANTHROPIC_BASE_URL: 'https://ai-gateway.vercel.sh',
            ANTHROPIC_AUTH_TOKEN: 'sk-ant-user-owned-token',
          },
        },
        null,
        2
      )}\n`
    );

    const plan = await buildSetupPlan([claudeCode], {
      home,
      apiKey,
      useKeychain: true,
      shellRcOverride: join(home, '.zshrc'),
    });
    await applyPlan(plan, { backup: false });

    const settings = JSON.parse(await readFile(settingsPath(), 'utf8')) as {
      env: Record<string, string>;
    };
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-ant-user-owned-token');
  });
});
