import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as tomlParse } from 'smol-toml';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildSetupPlan, claudeCode, codex, keychainCommand } from '../src';
import type { SetupContext } from '../src/types';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-keys-'));
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const DESKTOP_ITEM = {
  service: 'Vercel AI Gateway',
  account: 'vercel-desktop-key',
};
const HELPER = keychainCommand(DESKTOP_ITEM);
const desktop = {
  useKeychain: true,
  keychainCommands: true,
  keychain: DESKTOP_ITEM,
};
const plan = (agent: typeof codex, ctx: Partial<SetupContext> = {}) =>
  buildSetupPlan([agent], {
    apiKey: 'vck_1',
    home,
    shellRcOverride: join(home, '.zshrc'),
    overrides: {
      'claude-code': join(home, 'settings.json'),
      codex: join(home, 'config.toml'),
    },
    ...ctx,
  });
const file = (
  changes: Awaited<ReturnType<typeof plan>>['changes'],
  name: string
) => changes.find(change => change.path.endsWith(name));

describe('Claude Code key commands', () => {
  it('reads the token with apiKeyHelper and retires the shell export', async () => {
    await writeFile(
      join(home, 'settings.json'),
      JSON.stringify({ env: { ANTHROPIC_AUTH_TOKEN: 'old' } })
    );
    await writeFile(
      join(home, '.zshrc'),
      "# >>> vercel ai-gateway >>>\nexport ANTHROPIC_AUTH_TOKEN='old'\nexport KEEP='1'\n# <<< vercel ai-gateway <<<\n"
    );
    const { changes } = await plan(claudeCode, desktop);
    const settings = JSON.parse(file(changes, 'settings.json')?.next ?? '');
    expect(settings.apiKeyHelper).toBe(HELPER);
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    const rc = file(changes, '.zshrc')?.next ?? '';
    expect(rc).not.toContain('ANTHROPIC_AUTH_TOKEN');
    expect(rc).toContain("export KEEP='1'");
  });

  it('keeps the shell export without key commands, taking out a token left in the file', async () => {
    await writeFile(
      join(home, 'settings.json'),
      JSON.stringify({
        apiKeyHelper: HELPER,
        env: { ANTHROPIC_AUTH_TOKEN: 'old' },
      })
    );
    const { changes } = await plan(claudeCode, {
      useKeychain: true,
      keychain: DESKTOP_ITEM,
    });
    const settings = JSON.parse(file(changes, 'settings.json')?.next ?? '');
    expect(settings.apiKeyHelper).toBeUndefined();
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    expect(file(changes, '.zshrc')?.next).toContain(
      'export ANTHROPIC_AUTH_TOKEN='
    );
  });

  it('leaves a helper the person wrote, and writes the token in file mode', async () => {
    await writeFile(
      join(home, 'settings.json'),
      JSON.stringify({ apiKeyHelper: 'op read op://me/key' })
    );
    const { changes } = await plan(claudeCode);
    const settings = JSON.parse(file(changes, 'settings.json')?.next ?? '');
    expect(settings.apiKeyHelper).toBe('op read op://me/key');
    expect(settings.env.ANTHROPIC_AUTH_TOKEN).toBe('vck_1');
  });
});

describe('Codex key commands', () => {
  const provider = (changes: Awaited<ReturnType<typeof plan>>['changes']) =>
    (
      tomlParse(file(changes, 'config.toml')?.next ?? '') as {
        model_providers: Record<string, Record<string, unknown>>;
      }
    ).model_providers.vercel;

  it("reads the key with the provider's auth command and exports nothing", async () => {
    await writeFile(
      join(home, 'config.toml'),
      '[model_providers.vercel]\nenv_key = "AI_GATEWAY_API_KEY"\n'
    );
    const { changes } = await plan(codex, desktop);
    expect(provider(changes)).toMatchObject({
      auth: {
        command: '/usr/bin/security',
        args: [
          'find-generic-password',
          '-s',
          'Vercel AI Gateway',
          '-a',
          'vercel-desktop-key',
          '-w',
        ],
      },
    });
    expect(provider(changes).env_key).toBeUndefined();
    expect(file(changes, '.zshrc')).toBeUndefined();
  });

  it('replaces an auth command setup wrote with env_key without key commands', async () => {
    await writeFile(
      join(home, 'config.toml'),
      '[model_providers.vercel.auth]\ncommand = "/usr/bin/security"\nargs = ["find-generic-password", "-s", "Vercel AI Gateway", "-a", "vercel-ai-gateway", "-w"]\n'
    );
    const { changes } = await plan(codex, { useKeychain: true });
    expect(provider(changes).auth).toBeUndefined();
    expect(provider(changes).env_key).toBe('AI_GATEWAY_API_KEY');
  });

  it("keeps an auth command the person wrote and doesn't add env_key next to it", async () => {
    await writeFile(
      join(home, 'config.toml'),
      '[model_providers.vercel.auth]\ncommand = "op"\nargs = ["read", "op://me/key"]\n'
    );
    const { changes } = await plan(codex, desktop);
    expect(provider(changes).auth).toEqual({
      command: 'op',
      args: ['read', 'op://me/key'],
    });
    expect(provider(changes).env_key).toBeUndefined();
  });
});
