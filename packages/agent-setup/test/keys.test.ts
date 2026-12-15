import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  type KeychainAccess,
  setKeychainAccessForTests,
} from '../src/keychain-access';
import { discoverGatewayKeys, gatewayKeyFingerprint } from '../src/keys';

process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
let home: string;
let rc: string;
const shellKey = 'vck_shellrckey1234567890';
const cliKey = 'vck_clikeychainkey123456';

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'agent-setup-keys-'));
  rc = join(home, '.zshrc');
  await writeFile(
    rc,
    `export AI_GATEWAY_API_KEY='vck_outsidetheblock1234'\n# >>> vercel ai-gateway >>>\nexport AI_GATEWAY_API_KEY='${shellKey}'\n# <<< vercel ai-gateway <<<\n`
  );
});

afterEach(async () => {
  process.env.VERCEL_AGENT_SETUP_KEYCHAIN = '0';
  setKeychainAccessForTests(undefined);
  await rm(home, { recursive: true, force: true });
});

function keychain(values: Record<string, string | null | undefined>) {
  const reads: string[] = [];
  const access: KeychainAccess = {
    async read(item) {
      reads.push(item.account);
      return values[item.account] ?? null;
    },
    exists: async () => false,
    addIfMissing: async () => {},
    remove: async () => true,
  };
  return { access, reads };
}

describe('discoverGatewayKeys', () => {
  it('finds keys in the shell block and the environment, by fingerprint only', async () => {
    const keys = await discoverGatewayKeys({
      home,
      shellRcOverride: rc,
      env: { AI_GATEWAY_API_KEY: shellKey },
    });
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(shellKey),
        last4: '7890',
        sources: [
          { kind: 'shell', path: rc },
          { kind: 'environment', name: 'AI_GATEWAY_API_KEY' },
        ],
      },
    ]);
    expect(JSON.stringify(keys)).not.toMatch(/vck_/);
  });

  it('finds keys exported under any variable name, deduped by key', async () => {
    const zedKey = `vck_${'zed'.repeat(6)}`;
    const otherKey = `vck_${'other'.repeat(4)}`;
    const keys = await discoverGatewayKeys({
      home,
      shellRcOverride: join(home, 'none'),
      env: {
        VERCEL_AI_GATEWAY_API_KEY: zedKey,
        AIDER_OPENAI_API_KEY: zedKey,
        COPILOT_PROVIDER_API_KEY: otherKey,
        GROK_CODE_XAI_API_KEY: otherKey,
        PATH: '/usr/bin',
      },
    });
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(zedKey),
        last4: zedKey.slice(-4),
        sources: [
          { kind: 'environment', name: 'VERCEL_AI_GATEWAY_API_KEY' },
          { kind: 'environment', name: 'AIDER_OPENAI_API_KEY' },
        ],
      },
      {
        fingerprint: gatewayKeyFingerprint(otherKey),
        last4: otherKey.slice(-4),
        sources: [
          { kind: 'environment', name: 'COPILOT_PROVIDER_API_KEY' },
          { kind: 'environment', name: 'GROK_CODE_XAI_API_KEY' },
        ],
      },
    ]);
  });

  it('fingerprints a quoted or padded environment value like the shell copy', async () => {
    const keys = await discoverGatewayKeys({
      home,
      shellRcOverride: rc,
      env: { AI_GATEWAY_API_KEY: ` '${shellKey}'\n` },
    });
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(shellKey),
        last4: '7890',
        sources: [
          { kind: 'shell', path: rc },
          { kind: 'environment', name: 'AI_GATEWAY_API_KEY' },
        ],
      },
    ]);
  });

  it('finds every distinct key in the shell block', async () => {
    const secondKey = `vck_${'second'.repeat(3)}`;
    await writeFile(
      rc,
      `# >>> vercel ai-gateway >>>\nexport AI_GATEWAY_API_KEY='${shellKey}'\nexport AI_GATEWAY_API_KEY='${secondKey}'\nexport AI_GATEWAY_API_KEY='${shellKey}'\n# <<< vercel ai-gateway <<<\n`
    );
    const keys = await discoverGatewayKeys({
      home,
      shellRcOverride: rc,
      env: {},
    });
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(shellKey),
        last4: '7890',
        sources: [{ kind: 'shell', path: rc }],
      },
      {
        fingerprint: gatewayKeyFingerprint(secondKey),
        last4: secondKey.slice(-4),
        sources: [{ kind: 'shell', path: rc }],
      },
    ]);
  });

  it('reads the Keychain items it is given, through the injected Keychain', async () => {
    delete process.env.VERCEL_AGENT_SETUP_KEYCHAIN;
    const { access, reads } = keychain({
      'vercel-ai-gateway': cliKey,
      'host-key': 'not a gateway key',
      locked: undefined,
    });
    setKeychainAccessForTests(access);
    const keys = await discoverGatewayKeys({
      home,
      env: {},
      shellRcOverride: join(home, 'none'),
      keychainItems: [
        { service: 'Vercel AI Gateway', account: 'host-key', label: 'Host' },
        { service: 'Vercel AI Gateway', account: 'locked' },
        { service: 'Vercel AI Gateway', account: 'vercel-ai-gateway' },
      ],
    });
    expect(reads.sort()).toEqual(['host-key', 'locked', 'vercel-ai-gateway']);
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(cliKey),
        last4: '3456',
        sources: [
          {
            kind: 'keychain',
            service: 'Vercel AI Gateway',
            account: 'vercel-ai-gateway',
          },
        ],
      },
    ]);
  });

  it('fingerprints the key inside a Keychain value like the shell copy', async () => {
    delete process.env.VERCEL_AGENT_SETUP_KEYCHAIN;
    setKeychainAccessForTests(
      keychain({ 'vercel-ai-gateway': `{"apiKey":"${shellKey}"}` }).access
    );
    const keys = await discoverGatewayKeys({
      home,
      env: {},
      shellRcOverride: rc,
    });
    expect(keys).toEqual([
      {
        fingerprint: gatewayKeyFingerprint(shellKey),
        last4: '7890',
        sources: [
          {
            kind: 'keychain',
            service: 'Vercel AI Gateway',
            account: 'vercel-ai-gateway',
          },
          { kind: 'shell', path: rc },
        ],
      },
    ]);
  });

  it('never asks the Keychain when VERCEL_AGENT_SETUP_KEYCHAIN=0', async () => {
    const { access, reads } = keychain({ 'vercel-ai-gateway': cliKey });
    setKeychainAccessForTests(access);
    const keys = await discoverGatewayKeys({
      home,
      env: {},
      shellRcOverride: rc,
    });
    expect(reads).toEqual([]);
    expect(keys.map(k => k.sources[0].kind)).toEqual(['shell']);
  });
});
