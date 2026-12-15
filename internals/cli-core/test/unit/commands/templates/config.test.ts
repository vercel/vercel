import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  deploymentConfigSchema,
  readConfig,
} from '../../../../src/commands/templates/config';

afterEach(() => vi.unstubAllEnvs());

it('loads secret references relative to the config file, without embedding values in config', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-config-'));
  try {
    await writeFile(join(directory, 'secret'), 'sensitive-value');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ env: { TOKEN: { file: './secret' } } })
    );
    const result = await readConfig(directory, 'config.json');
    expect(result.env).toEqual({ TOKEN: 'sensitive-value' });
    expect(JSON.stringify(result.config)).not.toContain('sensitive-value');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('loads connector credentials from a referenced file without embedding them in configuration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-connector-config-'));
  try {
    await writeFile(
      join(directory, 'credentials.json'),
      JSON.stringify({ clientSecret: 'private-provider-secret' })
    );
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        connectors: {
          'connect-0': { credentials: { file: './credentials.json' } },
        },
      })
    );
    const result = await readConfig(directory, 'config.json');
    expect(result.connectorCredentials).toEqual({
      'connect-0': { clientSecret: 'private-provider-secret' },
    });
    expect(JSON.stringify(result.config)).not.toContain(
      'private-provider-secret'
    );
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('identifies a missing environment file without exposing its path or raw OS error', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-config-'));
  try {
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ env: { API_KEY: { file: './private-value-file' } } })
    );
    await expect(readConfig(directory, 'config.json')).rejects.toMatchObject({
      reason: 'invalid_config',
      message: expect.stringContaining('file was not found'),
      data: { keys: ['API_KEY'] },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  ['a trailing newline', 'sensitive-value\n', 'sensitive-value'],
  ['a trailing CRLF', 'sensitive-value\r\n', 'sensitive-value'],
  ['several trailing newlines', 'sensitive-value\n\n\r\n', 'sensitive-value'],
  [
    'other surrounding whitespace',
    '  sensitive value\t\n',
    '  sensitive value\t',
  ],
  ['an inner newline', 'line-one\nline-two\n', 'line-one\nline-two'],
])('strips only trailing newlines from a file value with %s', async (_, contents, expected) => {
  const directory = await mkdtemp(join(tmpdir(), 'template-config-'));
  try {
    await writeFile(join(directory, 'secret'), contents);
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ env: { TOKEN: { file: './secret' } } })
    );
    const result = await readConfig(directory, 'config.json');
    expect(result.env).toEqual({ TOKEN: expected });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('reports a file holding only newlines as a missing environment value', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-config-'));
  try {
    await writeFile(join(directory, 'secret'), '\n\r\n');
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({ env: { TOKEN: { file: './secret' } } })
    );
    await expect(readConfig(directory, 'config.json')).rejects.toMatchObject({
      reason: 'missing_environment',
      data: { keys: ['TOKEN'] },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('keeps process environment values exactly as set', async () => {
  vi.stubEnv('TEMPLATE_CONFIG_TEST_VALUE', 'value\n');
  const directory = await mkdtemp(join(tmpdir(), 'template-config-'));
  try {
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        env: { TOKEN: { env: 'TEMPLATE_CONFIG_TEST_VALUE' } },
      })
    );
    const result = await readConfig(directory, 'config.json');
    expect(result.env).toEqual({ TOKEN: 'value\n' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it.each([
  'my-app',
  'my.app',
  'my_app',
  '1app',
  'a'.repeat(100),
])('accepts the project name %s that Vercel allows', name => {
  expect(
    deploymentConfigSchema.safeParse({ projects: { web: { name } } }).success
  ).toBe(true);
});

it.each([
  'My-App',
  'my app',
  'my---app',
  '',
  'a'.repeat(101),
])('rejects the project name %j that Vercel does not allow', name => {
  expect(
    deploymentConfigSchema.safeParse({ projects: { web: { name } } }).success
  ).toBe(false);
});

describe('reconcile entries', () => {
  it.each([
    [{ operation: 'connect-create:events', receipt: { id: 'scl_1' } }, true],
    [{ operation: 'connect-create:events', nothingCreated: true }, true],
    [{ operation: 'resource:db', nothingCreated: true }, false],
    [
      {
        operation: 'connect-create:events',
        receipt: { id: 'scl_1' },
        nothingCreated: true,
      },
      false,
    ],
    [{ operation: 'connect-create:events' }, false],
  ])('validates %j', (reconcile, valid) => {
    expect(deploymentConfigSchema.safeParse({ reconcile }).success).toBe(valid);
  });
});

it('explains an invalid reconcile entry', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'template-reconcile-'));
  try {
    await writeFile(
      join(directory, 'config.json'),
      JSON.stringify({
        reconcile: { operation: 'resource:db', nothingCreated: true },
      })
    );
    await expect(readConfig(directory, 'config.json')).rejects.toMatchObject({
      reason: 'invalid_config',
      message: expect.stringContaining(
        'nothingCreated only applies to connector creation'
      ),
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
