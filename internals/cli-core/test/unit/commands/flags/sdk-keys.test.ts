import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { readFile, stat } from 'node:fs/promises';
import { outputJSON } from 'fs-extra';
import { join } from 'node:path';
import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import flags from '../../../../src/commands/flags';
import { quoteArg } from '../../../../src/util/flags/quote-arg';
import {
  removeProjectLink,
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { useFlags, defaultSdkKeys } from '../../../mocks/flags';
import type { SdkKey } from '../../../../src/util/flags/types';

type EvaluationsResponse =
  | { status: number }
  | { summary: Record<string, unknown>[] };

async function usePersonalProject() {
  client.reset();
  useUser({ id: 'user_123' });
  useProject({
    ...defaultProject,
    id: 'prj_personal',
    name: 'personal-project',
    accountId: 'user_123',
  });
  useFlags();
  let metricsRequests = 0;
  client.scenario.post('/metrics/v1', (_req, res) => {
    metricsRequests++;
    res.json({ summary: [] });
  });
  const cwd = setupTmpDir();
  await outputJSON(join(cwd, '.vercel/project.json'), {
    orgId: 'user_123',
    projectId: 'prj_personal',
  });
  client.cwd = cwd;
  client.stdin.isTTY = false;
  return { metricsRequests: () => metricsRequests };
}

describe('flags sdk-keys', () => {
  let postedBody: Record<string, unknown> | undefined;
  let evaluationsResponse: EvaluationsResponse;

  beforeEach(() => {
    postedBody = undefined;
    evaluationsResponse = { summary: [] };
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    useFlags();
    client.scenario.post('/metrics/v1', (req, res) => {
      postedBody = req.body as Record<string, unknown>;
      if ('status' in evaluationsResponse) {
        res.status(evaluationsResponse.status).json({
          error: { code: 'forbidden', message: 'Forbidden' },
        });
        return;
      }
      res.json({
        summary: evaluationsResponse.summary,
        queryId: 'query_test',
        meta: {
          sources: [],
          statistics: {
            elapsedMs: 1,
            databaseElapsedMs: 1,
            rowsRead: 1,
            bytesRead: 10,
          },
        },
      });
    });
    const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.cwd = cwd;
    // Disable TTY to prevent interactive prompts
    client.stdin.isTTY = false;
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('flags', 'sdk-keys', '--help');
      const exitCodePromise = flags(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:sdk-keys',
          value: 'sdk-keys',
        },
        {
          key: 'flag:help',
          value: 'flags sdk-keys',
        },
      ]);
    });
  });

  it('errors when invoked without subcommand', async () => {
    client.setArgv('flags', 'sdk-keys');
    const exitCodePromise = flags(client);
    await expect(exitCodePromise).resolves.toBe(2);
  });

  describe('ls', () => {
    it('tracks `ls` subcommand', async () => {
      client.setArgv('flags', 'sdk-keys', 'ls');
      await flags(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:sdk-keys',
          value: 'sdk-keys',
        },
        {
          key: 'subcommand:ls',
          value: 'ls',
        },
      ]);
    });

    it('lists SDK keys with --project when the cwd is not linked', async () => {
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      removeProjectLink(cwd);
      client.cwd = cwd;

      client.setArgv(
        'flags',
        'sdk-keys',
        'ls',
        '--project',
        'vercel-flags-test',
        '--json'
      );
      const exitCode = await flags(client);

      expect(exitCode).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).sdkKeys).toHaveLength(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:sdk-keys', value: 'sdk-keys' },
        { key: 'subcommand:ls', value: 'ls' },
        { key: 'option:project', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('renders the partial key value in the default table output', async () => {
      client.setArgv('flags', 'sdk-keys', 'ls');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      const stdout = client.stdout.getFullOutput();
      const combined = `${stderr}\n${stdout}`;

      expect(combined).toContain('Partial Key Value');
      expect(combined).toContain('vf_server_abc********');
      expect(combined).toContain('vf_client_def********');
    });

    it('never leaks cleartext secrets in the default table output', async () => {
      // Simulate a mixed-version window where the API still returns
      // plaintext `keyValue` / `tokenValue` / `connectionString` on LIST.
      // The CLI must strip these fields regardless of what the API returns.
      // Cast through `unknown` because we are deliberately simulating a
      // non-conformant API payload: `SdkKey` no longer declares the
      // plaintext fields, but we want to prove the CLI strips them even
      // if a stale API deploy sneaks them onto the LIST response.
      const sdkKeysWithSecrets = [
        {
          ...defaultSdkKeys[0],
          keyValue: 'vf_server_fullsecretvalue_should_not_leak',
          tokenValue: 'tok_fullsecrettoken_should_not_leak',
          connectionString:
            'https://flags.vercel.com/v1/flags/secret_should_not_leak',
        },
      ] as unknown as SdkKey[];
      client.reset();
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-flags-test',
        name: 'vercel-flags-test',
      });
      useFlags(undefined, sdkKeysWithSecrets);
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      client.cwd = cwd;
      client.stdin.isTTY = false;

      client.setArgv('flags', 'sdk-keys', 'ls');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      const stdout = client.stdout.getFullOutput();
      const combined = `${stderr}\n${stdout}`;

      expect(combined).not.toContain(
        'vf_server_fullsecretvalue_should_not_leak'
      );
      expect(combined).not.toContain('tok_fullsecrettoken_should_not_leak');
      expect(combined).not.toContain('secret_should_not_leak');
    });

    it('never leaks cleartext secrets in --json output', async () => {
      // Same mixed-version simulation as the table-output test, but asserts
      // the JSON contract exposed to scripts. Even if a stale API deploy
      // still returns plaintext on LIST, `flags sdk-keys ls --json` must
      // never surface `keyValue`, `tokenValue`, or `connectionString` to
      // stdout.
      // Cast through `unknown` because we are deliberately simulating a
      // non-conformant API payload: `SdkKey` no longer declares the
      // plaintext fields, but we want to prove the CLI strips them even
      // if a stale API deploy sneaks them onto the LIST response.
      const sdkKeysWithSecrets = [
        {
          ...defaultSdkKeys[0],
          keyValue: 'vf_server_fullsecretvalue_should_not_leak_json',
          tokenValue: 'tok_fullsecrettoken_should_not_leak_json',
          connectionString:
            'https://flags.vercel.com/v1/flags/secret_should_not_leak_json',
        },
        {
          ...defaultSdkKeys[1],
          keyValue: 'vf_client_fullsecretvalue_should_not_leak_json',
        },
      ] as unknown as SdkKey[];
      client.reset();
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-flags-test',
        name: 'vercel-flags-test',
      });
      useFlags(undefined, sdkKeysWithSecrets);
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      client.cwd = cwd;
      client.stdin.isTTY = false;

      client.setArgv('flags', 'sdk-keys', 'ls', '--json');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);

      const raw = client.stdout.getFullOutput();
      expect(raw).not.toContain('vf_server_fullsecretvalue_should_not_leak');
      expect(raw).not.toContain('vf_client_fullsecretvalue_should_not_leak');
      expect(raw).not.toContain('tok_fullsecrettoken_should_not_leak');
      expect(raw).not.toContain('secret_should_not_leak');

      const parsed = JSON.parse(raw);
      expect(parsed.sdkKeys).toHaveLength(2);
      for (const row of parsed.sdkKeys) {
        expect(row).not.toHaveProperty('keyValue');
        expect(row).not.toHaveProperty('tokenValue');
        expect(row).not.toHaveProperty('connectionString');
      }
    });

    describe('--json', () => {
      it('outputs valid JSON with SDK key data', async () => {
        client.setArgv('flags', 'sdk-keys', 'ls', '--json');
        const exitCode = await flags(client);
        expect(exitCode).toEqual(0);

        const output = client.stdout.getFullOutput();
        const parsed = JSON.parse(output);

        expect(parsed).toHaveProperty('sdkKeys');
        expect(parsed.sdkKeys).toHaveLength(2);
        expect(parsed.sdkKeys[0]).toHaveProperty('hashKey');
        expect(parsed.sdkKeys[0]).toHaveProperty('type');
        expect(parsed.sdkKeys[0]).toHaveProperty('environment');
        expect(parsed.sdkKeys[0]).toHaveProperty('createdAt');
        expect(parsed.sdkKeys[0]).toHaveProperty(
          'partialKeyValue',
          'vf_server_abc********'
        );
      });

      it('tracks telemetry for --json', async () => {
        client.setArgv('flags', 'sdk-keys', 'ls', '--json');
        await flags(client);
        expect(client.telemetryEventStore).toHaveTelemetryEvents([
          {
            key: 'subcommand:sdk-keys',
            value: 'sdk-keys',
          },
          {
            key: 'subcommand:ls',
            value: 'ls',
          },
          {
            key: 'flag:json',
            value: 'TRUE',
          },
        ]);
      });
    });
  });

  describe('add', () => {
    it('tracks `add` subcommand', async () => {
      client.setArgv(
        'flags',
        'sdk-keys',
        'add',
        '--type',
        'server',
        '--environment',
        'production'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:sdk-keys',
          value: 'sdk-keys',
        },
        {
          key: 'subcommand:create',
          value: 'add',
        },
        {
          key: 'option:type',
          value: 'server',
        },
        {
          key: 'option:environment',
          value: 'production',
        },
      ]);
    });

    it.each([
      'invalid',
      'client',
      'mobile',
    ])('errors with invalid type %s before checking project link', async invalidType => {
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      removeProjectLink(cwd);
      client.cwd = cwd;
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        invalidType,
        '--environment',
        'production'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        `Invalid type: ${invalidType}. Must be one of: server`
      );
      expect(stderr).not.toContain('client, mobile');
    });

    it.each([
      'client',
      'mobile',
    ])('emits structured JSON in non-interactive mode when --type is %s', async invalidType => {
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        invalidType,
        '--environment',
        'production',
        '--project',
        'vercel-flags-test',
        '--label',
        'My Key',
        '--non-interactive'
      );

      try {
        const exitCode = await flags(client);
        expect(exitCode).toBe(2);
        const parsed = JSON.parse(client.stdout.getFullOutput());
        expect(parsed.status).toBe('error');
        expect(parsed.reason).toBe('invalid_arguments');
        expect(parsed.message).toBe(
          `Invalid type: ${invalidType}. Must be one of: server`
        );
        expect(parsed.next[0].command).toContain(
          "flags sdk-keys create --type server --environment production --label 'My Key'"
        );
        expect(parsed.next[0].command).toContain('--project vercel-flags-test');
        expect(parsed.next[0].command).not.toContain('client');
        expect(parsed.next[0].command).not.toContain('mobile');
      } finally {
        client.nonInteractive = false;
      }
    });

    it('emits JSON error on stderr and preserves flags when --type is invalid with --json', async () => {
      const outputPath = join(setupTmpDir(), 'flags-key.json');
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'client',
        '--environment',
        'production',
        '--project',
        'vercel-flags-test',
        '--output',
        outputPath,
        '--json'
      );

      const exitCode = await flags(client);
      expect(exitCode).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      const parsed = JSON.parse(client.stderr.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.reason).toBe('invalid_arguments');
      expect(parsed.message).toBe(
        'Invalid type: client. Must be one of: server'
      );
      expect(parsed.next[0].command).toContain(
        `flags sdk-keys create --type server --environment production --output ${quoteArg(outputPath)} --json`
      );
      expect(parsed.next[0].command).toContain('--project vercel-flags-test');
    });

    it('defaults --type to server without prompting when omitted', async () => {
      client.stdin.isTTY = true;
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--environment',
        'production',
        '--label',
        'My Key'
      );
      const selectSpy = vi.spyOn(client.input, 'select');

      try {
        const exitCode = await flags(client);
        expect(exitCode).toBe(0);
        expect(selectSpy).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain('server');
      } finally {
        selectSpy.mockRestore();
        client.stdin.isTTY = false;
      }
    });

    it('defaults --type to server in non-interactive mode and prompts for missing --environment', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--cwd',
        '/tmp',
        '--non-interactive'
      );

      try {
        const exitCode = await flags(client);
        expect(exitCode).toBe(2);
        const parsed = JSON.parse(client.stdout.getFullOutput());
        expect(parsed.status).toBe('error');
        expect(parsed.reason).toBe('missing_arguments');
        expect(parsed.message).toContain('--environment');
        expect(parsed.next[0].command).toContain(
          'flags sdk-keys create --type server --environment <production|preview|development>'
        );
        expect(parsed.next[0].command).not.toContain('client');
        expect(parsed.next[0].command).not.toContain('mobile');
        expect(parsed.next[0].command).toContain('--cwd');
        expect(parsed.next[0].command).toContain('--non-interactive');
      } finally {
        client.nonInteractive = false;
      }
    });

    it('errors without prompting when --environment is missing and stdin is not a TTY', async () => {
      client.setArgv('flags', 'sdk-keys', 'create');
      const selectSpy = vi.spyOn(client.input, 'select');

      try {
        const exitCode = await flags(client);
        expect(exitCode).toBe(2);
        expect(selectSpy).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain(
          'Please provide --environment'
        );
      } finally {
        selectSpy.mockRestore();
      }
    });

    it('only lists server in --help for create', async () => {
      client.setArgv('flags', 'sdk-keys', 'create', '--help');
      const exitCode = await flags(client);
      expect(exitCode).toBe(0);
      const helpText = client.stderr.getFullOutput();
      expect(helpText).toContain(
        'The type of SDK key: server (default: server)'
      );
      expect(helpText).not.toContain('client');
      expect(helpText).not.toContain('mobile');
    });

    it.each([
      'invalid',
      '',
    ])('errors with invalid environment %j before checking project link', async invalidEnv => {
      const cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      removeProjectLink(cwd);
      client.cwd = cwd;
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'server',
        '--environment',
        invalidEnv
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain('Invalid environment');
    });

    it('emits structured JSON when --non-interactive is passed in argv without client.nonInteractive', async () => {
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'client',
        '--environment',
        'production',
        '--non-interactive'
      );
      const exitCode = await flags(client);
      expect(exitCode).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.status).toBe('error');
      expect(parsed.reason).toBe('invalid_arguments');
      expect(parsed.message).toBe(
        'Invalid type: client. Must be one of: server'
      );
    });
  });

  describe('--json create', () => {
    it('preserves creation options when requesting a credential file', async () => {
      const initialKeyCount = defaultSdkKeys.length;
      const args = [
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'server',
        '--environment',
        'production',
        '--label',
        'Production server key',
        '--project',
        'vercel-flags-test',
        '--scope',
        'team_dummy',
        '--cwd',
        client.cwd,
        '--json',
      ];
      client.setArgv(...args, '--token', 'secret-token', '--');

      expect(await flags(client)).toBe(2);
      const stderr = client.stderr.getFullOutput();
      const result = JSON.parse(stderr);
      expect(result).toMatchObject({
        status: 'action_required',
        reason: 'missing_arguments',
      });
      expect(result).not.toHaveProperty('userActionRequired');
      expect(result.next[0].argv).toEqual([
        'vercel',
        ...args,
        '--output',
        '<PATH>',
        '--',
      ]);
      expect(result.next[0].command).toBe(
        `vercel flags sdk-keys create --type server --environment production --label 'Production server key' --project vercel-flags-test --scope team_dummy --cwd ${quoteArg(client.cwd)} --json --output '<PATH>' --`
      );
      expect(stderr).not.toContain('secret-token');
      expect(client.stdout.getFullOutput()).toBe('');
      expect(defaultSdkKeys).toHaveLength(initialKeyCount);
    });

    it('writes the credential to a mode-0600 file and excludes it from JSON', async () => {
      const outputPath = join(setupTmpDir(), 'flags-key.json');
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'server',
        '--environment',
        'production',
        '--output',
        outputPath,
        '--json'
      );

      expect(await flags(client)).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      const credential = JSON.parse(await readFile(outputPath, 'utf8'));
      expect(result).toMatchObject({
        sdkKey: { type: 'server', environment: 'production' },
        credentialFile: outputPath,
        outcome: 'created',
      });
      expect(result).not.toHaveProperty('keyValue');
      expect(result).not.toHaveProperty('connectionString');
      expect(credential.keyValue).toContain('vercel_flags_');
      expect(credential.connectionString).toContain('flags.vercel.com');
      if (process.platform !== 'win32') {
        expect((await stat(outputPath)).mode & 0o777).toBe(0o600);
      }
    });
  });

  describe('rm', () => {
    it('tracks `rm` subcommand', async () => {
      client.setArgv(
        'flags',
        'sdk-keys',
        'rm',
        defaultSdkKeys[0].hashKey,
        '--yes'
      );
      const exitCode = await flags(client);
      expect(exitCode).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:sdk-keys',
          value: 'sdk-keys',
        },
        {
          key: 'subcommand:revoke',
          value: 'rm',
        },
        {
          key: 'argument:key',
          value: '[REDACTED]',
        },
        {
          key: 'flag:yes',
          value: 'TRUE',
        },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it.each([
      ['revoke', false],
      ['remove', true],
      ['rm', true],
    ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
      // The mock deletes from the shared list, so add a key for each run.
      const key: SdkKey = { ...defaultSdkKeys[0], hashKey: `sdk_key_${name}` };
      defaultSdkKeys.push(key);
      client.setArgv(
        'flags',
        'sdk-keys',
        name,
        key.hashKey,
        '--confirm-name',
        key.hashKey
      );
      expect(await flags(client)).toEqual(0);
      const warning = `\`vercel flags sdk-keys ${name}\` is deprecated. Use \`vercel flags sdk-keys revoke\`.`;
      if (deprecated) {
        expect(client.stderr.getFullOutput()).toContain(warning);
      } else {
        expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      }
      expect(client.stderr.getFullOutput()).toContain('has been revoked');
    });

    describe('approval', () => {
      let key: SdkKey;
      let created = 0;

      beforeEach(() => {
        // The mock deletes from the shared list, so each test gets its own key.
        key = {
          ...defaultSdkKeys[0],
          hashKey: `sdk_key_approval_${++created}`,
        };
        defaultSdkKeys.push(key);
      });

      const exists = () => defaultSdkKeys.includes(key);

      it('keeps --yes working for scripts, with a deprecation warning', async () => {
        client.setArgv('flags', 'sdk-keys', 'revoke', key.hashKey, '--yes');

        expect(await flags(client)).toEqual(0);
        expect(exists()).toBe(false);
        expect(client.stderr.getFullOutput()).toContain(
          `--yes is deprecated for this command. Use --confirm-name ${key.hashKey}.`
        );
      });

      it.each([
        ['y', false],
        ['n', true],
      ])('keeps reading a piped %s', async (answer, kept) => {
        client.setArgv('flags', 'sdk-keys', 'revoke', key.hashKey);
        const exitCode = flags(client);

        await expect(client.stderr).toOutput(
          `Revoke SDK Key ${key.hashKey}? (y/N)`
        );
        client.stdin.write(`${answer}\n`);

        expect(await exitCode).toEqual(0);
        expect(exists()).toBe(kept);
        expect(client.stderr.getFullOutput()).toContain(
          'Without a terminal, this will need --confirm-name in a future major version.'
        );
      });

      it('keeps the `error` document and exit 1 in non-interactive mode', async () => {
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--non-interactive'
        );

        expect(await flags(client)).toEqual(1);
        expect(exists()).toBe(true);
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload).toMatchObject({
          status: 'error',
          reason: 'confirmation_required',
          next: [
            {
              command: `vercel flags sdk-keys revoke ${key.hashKey} --non-interactive --confirm-name ${key.hashKey}`,
            },
          ],
        });
        expect(payload.next[0].command).not.toContain('--yes');
      });

      it.each([
        [[]],
        [['--yes']],
      ])('stops an agent passing %j, naming the command to run', async extra => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('flags', 'sdk-keys', 'revoke', key.hashKey, ...extra);

        expect(await flags(client)).toEqual(2);
        expect(exists()).toBe(true);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          status: 'action_required',
          reason: 'confirmation_required',
          userActionRequired: true,
          data: {
            consequence: 'destructive',
            kind: 'revoke',
            noun: 'SDK Key',
            target: key.hashKey,
            effects: [
              expect.stringContaining(
                `Revokes SDK Key ${key.hashKey.slice(0, 12)}... of project`
              ),
              `No evaluations reported for SDK key ${key.hashKey.slice(0, 12)}... in the last 3 days. SDKs older than @vercel/flags-core 1.6.0 do not report evaluations.`,
              'This cannot be undone.',
            ],
          },
          next: [
            {
              command: `vercel flags sdk-keys revoke ${key.hashKey} --confirm-name ${key.hashKey}`,
            },
          ],
        });
      });

      it('revokes for an agent with --confirm-name', async () => {
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey
        );

        expect(await flags(client)).toEqual(0);
        expect(exists()).toBe(false);
      });

      it('revokes nothing when --confirm-name names another key', async () => {
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          'sdk_key_other'
        );

        expect(await flags(client)).toEqual(2);
        expect(exists()).toBe(true);
        expect(client.stderr.getFullOutput()).toContain(
          `--confirm-name is "sdk_key_other", not the SDK Key hash "${key.hashKey}". Nothing was changed.`
        );
      });
    });

    describe('recent evaluations check', () => {
      let key: SdkKey;
      let created = 0;

      beforeEach(() => {
        key = { ...defaultSdkKeys[0], hashKey: `sdk_key_evals_${++created}` };
        defaultSdkKeys.push(key);
      });

      it('queries the key over the last 3 days', async () => {
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey
        );
        expect(await flags(client)).toEqual(0);
        expect(postedBody).toMatchObject({
          filter: `sdkKeyId:${JSON.stringify(key.hashKey)}`,
        });
      });

      it('warns before revoking a key that is still used', async () => {
        evaluationsResponse = {
          summary: [{ dimensions: {}, values: { value: 1234 } }],
        };
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey
        );
        expect(await flags(client)).toEqual(0);
        expect(client.stderr.getFullOutput()).toContain(
          `was used for 1,234 evaluations in the last 3 days. Revoking it breaks the clients that use it.`
        );
      });

      it('logs when no evaluations were reported', async () => {
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey
        );
        expect(await flags(client)).toEqual(0);
        expect(client.stderr.getFullOutput()).toContain(
          'No evaluations reported for SDK key'
        );
      });

      it('says how to verify when the check fails, and still revokes', async () => {
        evaluationsResponse = { status: 403 };
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey
        );
        expect(await flags(client)).toEqual(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('Could not check recent evaluations');
        expect(stderr).toContain(
          `vercel flags sdk-keys inspect ${key.hashKey} --since 30d`
        );
        expect(stderr).not.toContain('No evaluations reported');
        expect(defaultSdkKeys.includes(key)).toBe(false);
      });

      it('leaves a flag value with no safe Windows quoting out of the verify hint', async () => {
        const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
        Object.defineProperty(process, 'platform', { value: 'win32' });
        try {
          evaluationsResponse = { status: 403 };
          // A directory with cmd.exe operators cannot be quoted safely.
          const unsafeCwd = join(
            mkdtempSync(join(tmpdir(), 'sdk-keys-')),
            'a&b'
          );
          cpSync(client.cwd, unsafeCwd, { recursive: true });
          client.cwd = unsafeCwd;
          client.setArgv(
            'flags',
            'sdk-keys',
            'revoke',
            key.hashKey,
            '--confirm-name',
            key.hashKey,
            '--cwd',
            unsafeCwd
          );
          expect(await flags(client)).toEqual(0);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain(
            `vercel flags sdk-keys inspect ${key.hashKey} --since 30d`
          );
          expect(stderr).not.toContain('a&b');
        } finally {
          Object.defineProperty(process, 'platform', platform);
        }
      });

      it('adds the evaluations to the JSON result', async () => {
        evaluationsResponse = {
          summary: [{ dimensions: {}, values: { value: 5 } }],
        };
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey,
          '--json'
        );
        expect(await flags(client)).toEqual(0);
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          sdkKey: { hashKey: key.hashKey },
          outcome: 'revoked',
          evaluations: { total: 5, windowDays: 3 },
        });
      });

      it('reports a failed check as a null total in the JSON result', async () => {
        evaluationsResponse = { status: 403 };
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          key.hashKey,
          '--confirm-name',
          key.hashKey,
          '--json'
        );
        expect(await flags(client)).toEqual(0);
        expect(JSON.parse(client.stdout.getFullOutput()).evaluations).toEqual({
          total: null,
          windowDays: 3,
        });
      });

      it('errors for an unknown key before any metrics query', async () => {
        let requests = 0;
        client.scenario.post('/metrics/v1', (_req, res) => {
          requests++;
          res.json({ summary: [] });
        });
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          'nonexistent-key',
          '--confirm-name',
          'nonexistent-key'
        );
        expect(await flags(client)).toEqual(1);
        expect(client.stderr.getFullOutput()).toContain('SDK key not found');
        expect(client.stderr.getFullOutput()).toContain(
          'flags sdk-keys ls --json'
        );
        expect(requests).toBe(0);
      });

      it('skips the check for a personal account', async () => {
        const { metricsRequests } = await usePersonalProject();
        const personalKey = { ...defaultSdkKeys[0], hashKey: 'sdk_key_pers' };
        defaultSdkKeys.push(personalKey);
        client.setArgv(
          'flags',
          'sdk-keys',
          'revoke',
          personalKey.hashKey,
          '--confirm-name',
          personalKey.hashKey
        );
        expect(await flags(client)).toEqual(0);
        expect(metricsRequests()).toBe(0);
        expect(client.stderr.getFullOutput()).not.toContain('evaluations');
        expect(defaultSdkKeys.includes(personalKey)).toBe(false);
      });

      it('lists the evaluations in the preview for an agent', async () => {
        evaluationsResponse = {
          summary: [{ dimensions: {}, values: { value: 1 } }],
        };
        client.isAgent = true;
        client.nonInteractive = true;
        client.setArgv('flags', 'sdk-keys', 'revoke', key.hashKey);
        expect(await flags(client)).toEqual(2);
        expect(
          JSON.parse(client.stdout.getFullOutput()).data.effects
        ).toContain(
          `SDK key ${key.hashKey.slice(0, 12)}... was used for 1 evaluation in the last 3 days. Revoking it breaks the clients that use it.`
        );
        expect(defaultSdkKeys.includes(key)).toBe(true);
      });
    });

    it('errors when SDK key is not found', async () => {
      client.setArgv('flags', 'sdk-keys', 'rm', 'nonexistent-key', '--yes');
      const exitCode = await flags(client);
      expect(exitCode).toEqual(1);
      expect(client.stderr.getFullOutput()).toContain('SDK key not found');
    });

    it('emits structured JSON in non-interactive mode when hash key is missing', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv(
        'flags',
        'sdk-keys',
        'rm',
        '--cwd',
        '/tmp',
        '--non-interactive'
      );

      const exitCode = await flags(client);

      expect(exitCode).toBe(2);
      const out = client.stdout.getFullOutput();
      const parsed = JSON.parse(out);
      expect(parsed.status).toBe('error');
      expect(parsed.reason).toBe('missing_arguments');
      expect(parsed.message).toContain('hash');
      expect(parsed.next).toBeDefined();
      expect(parsed.next.length).toBeGreaterThanOrEqual(1);
      expect(parsed.next[0].command).toContain('flags sdk-keys revoke');
      expect(parsed.next[0].command).toContain('<hashKey>');
      expect(parsed.next[0].command).toContain('--cwd');
      expect(parsed.next[0].command).toContain('--non-interactive');
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });
  });

  describe('inspect', () => {
    // The mock list is shared and `rm` tests delete from it, so use our own key.
    const key: SdkKey = { ...defaultSdkKeys[0], hashKey: 'sdk_key_inspect' };

    beforeEach(() => {
      defaultSdkKeys.push(key);
    });

    afterEach(() => {
      const index = defaultSdkKeys.indexOf(key);
      if (index !== -1) defaultSdkKeys.splice(index, 1);
    });

    it('tracks `inspect` subcommand', async () => {
      client.setArgv(
        'flags',
        'sdk-keys',
        'inspect',
        key.hashKey,
        '--since',
        '30d',
        '--json'
      );
      expect(await flags(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:sdk-keys', value: 'sdk-keys' },
        { key: 'subcommand:inspect', value: 'inspect' },
        { key: 'argument:key', value: '[REDACTED]' },
        { key: 'option:since', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('filters the evaluations metric by the key, over the last 3 days by default', async () => {
      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(new Date('2026-10-19T12:34:56.789Z'));
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
      try {
        expect(await flags(client)).toEqual(0);
      } finally {
        vi.useRealTimers();
      }
      expect(postedBody).toMatchObject({
        scope: { ownerId: 'team_dummy', projectIds: ['vercel-flags-test'] },
        timeRange: {
          start: '2026-10-16T12:34:56.000Z',
          end: '2026-10-19T12:34:56.000Z',
        },
        metrics: {
          value: { metric: 'vercel.flags.evaluation', aggregation: 'sum' },
        },
        filter: `sdkKeyId:${JSON.stringify(key.hashKey)}`,
      });
    });

    it('prints the details and the evaluation total', async () => {
      evaluationsResponse = {
        summary: [
          { dimensions: {}, values: { value: 1200 } },
          { dimensions: {}, values: { value: 34 } },
        ],
      };
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
      expect(await flags(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(key.hashKey);
      expect(stderr).toContain('production');
      expect(stderr).toContain('Production Server');
      expect(stderr).toContain('vf_server_abc********');
      expect(stderr).toContain('1,234');
      expect(stderr).toContain('older than @vercel/flags-core 1.6.0');
      expect(stderr).toContain('OIDC');
    });

    it('strips terminal control sequences from the label', async () => {
      const labelled: SdkKey = {
        ...key,
        hashKey: 'sdk_key_escape',
        label: 'bad\u001b[31m label\u0007',
      };
      defaultSdkKeys.push(labelled);
      try {
        client.setArgv('flags', 'sdk-keys', 'inspect', labelled.hashKey);
        expect(await flags(client)).toEqual(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('\u001b[31m');
        expect(stderr).not.toContain('\u0007');
      } finally {
        defaultSdkKeys.pop();
      }
    });

    it('outputs JSON with the details and the total', async () => {
      evaluationsResponse = {
        summary: [{ dimensions: {}, values: { value: 7 } }],
      };
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey, '--json');
      expect(await flags(client)).toEqual(0);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.sdkKey).toMatchObject({
        hashKey: key.hashKey,
        type: 'server',
        environment: 'production',
        label: 'Production Server',
        partialKeyValue: 'vf_server_abc********',
      });
      expect(parsed.evaluations.total).toBe(7);
      expect(parsed.evaluations.note).toContain('1.6.0');
    });

    it('reports zero as a count, not as unknown', async () => {
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey, '--json');
      expect(await flags(client)).toEqual(0);
      expect(JSON.parse(client.stdout.getFullOutput()).evaluations.total).toBe(
        0
      );
    });

    it('treats a failed metrics query as unknown, never zero', async () => {
      evaluationsResponse = { status: 403 };
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey, '--json');
      expect(await flags(client)).toEqual(0);
      const { evaluations } = JSON.parse(client.stdout.getFullOutput());
      expect(evaluations.total).toBeNull();
      expect(evaluations.note).toBeNull();

      client.reset();
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-flags-test',
        name: 'vercel-flags-test',
        accountId: 'team_dummy',
      });
      useFlags();
      client.scenario.post('/metrics/v1', (_req, res) => {
        res.status(403).json({ error: { code: 'forbidden', message: 'x' } });
      });
      client.cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
      expect(await flags(client)).toEqual(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Could not count evaluations');
      expect(stderr).toContain('permission to read feature flags');
      expect(stderr).not.toContain('Try again');
      expect(stderr).not.toMatch(/Evaluations:\s+0/);
    });

    it('says when the evaluations query timed out, after waiting 30 seconds', async () => {
      const timeouts: number[] = [];
      const spy = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
        timeouts.push(ms);
        return AbortSignal.abort(new DOMException('timed out', 'TimeoutError'));
      });
      try {
        client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
        expect(await flags(client)).toEqual(0);
      } finally {
        spy.mockRestore();
      }
      expect(timeouts).toContain(30_000);
      expect(client.stderr.getFullOutput()).toContain(
        'The metrics query timed out'
      );
    });

    it('fetches the SDK keys once, with or without a key argument', async () => {
      const fetchSpy = vi.spyOn(client, 'fetch');
      const keyListCalls = () =>
        fetchSpy.mock.calls.filter(([url]) =>
          String(url).endsWith('/feature-flags/sdk-keys')
        ).length;

      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
      expect(await flags(client)).toEqual(0);
      expect(keyListCalls()).toBe(1);

      fetchSpy.mockClear();
      client.stdin.isTTY = true;
      client.setArgv('flags', 'sdk-keys', 'inspect');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput('Select an SDK key to inspect:');
      client.stdin.write('\n');
      expect(await exitCode).toEqual(0);
      expect(keyListCalls()).toBe(1);
      fetchSpy.mockRestore();
    });

    it('does not print a lone prompt marker for blank lines', async () => {
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey);
      expect(await flags(client)).toEqual(0);
      expect(client.stderr.getFullOutput()).not.toMatch(/^> *$/m);
    });

    it('errors for an unknown key', async () => {
      client.setArgv('flags', 'sdk-keys', 'inspect', 'nonexistent-key');
      expect(await flags(client)).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('SDK key not found');
      expect(stderr).toContain('flags sdk-keys ls --json');
    });

    it('rejects projects owned by a personal account', async () => {
      const { metricsRequests } = await usePersonalProject();
      client.setArgv('flags', 'sdk-keys', 'inspect', key.hashKey, '--json');
      expect(await flags(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput()).error).toMatchObject({
        code: 'MISSING_SCOPE',
      });
      expect(metricsRequests()).toBe(0);
    });

    it('writes errors as JSON with --json', async () => {
      client.setArgv('flags', 'sdk-keys', 'inspect', 'nonexistent', '--json');
      expect(await flags(client)).toBe(1);
      expect(JSON.parse(client.stdout.getFullOutput()).error).toMatchObject({
        code: 'SDK_KEY_NOT_FOUND',
      });

      client.reset();
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
        id: 'vercel-flags-test',
        name: 'vercel-flags-test',
        accountId: 'team_dummy',
      });
      useFlags();
      client.cwd = setupUnitFixture('commands/flags/vercel-flags-test');
      client.setArgv(
        'flags',
        'sdk-keys',
        'inspect',
        key.hashKey,
        '--since',
        '1h',
        '--until',
        '2h',
        '--json'
      );
      expect(await flags(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput()).error).toMatchObject({
        code: 'INVALID_TIME',
      });
    });

    it('errors for an invalid time range', async () => {
      client.setArgv(
        'flags',
        'sdk-keys',
        'inspect',
        key.hashKey,
        '--since',
        '1h',
        '--until',
        '2h'
      );
      expect(await flags(client)).toEqual(2);
    });

    it('stops an agent without a key, naming how to find one', async () => {
      const exitSpy = vi
        .spyOn(process, 'exit')
        .mockImplementation((() => {}) as () => never);
      client.nonInteractive = true;
      client.setArgv('flags', 'sdk-keys', 'inspect', '--non-interactive');
      expect(await flags(client)).toBe(2);
      const parsed = JSON.parse(client.stdout.getFullOutput());
      expect(parsed.reason).toBe('missing_arguments');
      expect(parsed.next[0].command).toContain(
        'flags sdk-keys inspect <hashKey>'
      );
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('lets a person select the key when omitted', async () => {
      client.stdin.isTTY = true;
      client.setArgv('flags', 'sdk-keys', 'inspect');
      const exitCode = flags(client);
      await expect(client.stderr).toOutput('Select an SDK key to inspect:');
      client.stdin.write('\n');
      expect(await exitCode).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain('SDK key sdk_key_');
    });
  });

  describe('subcommand name', () => {
    function useCreation() {
      useFlags();
    }

    it('warns when invoked as the deprecated add name', async () => {
      useCreation();
      client.setArgv(
        'flags',
        'sdk-keys',
        'add',
        '--type',
        'server',
        '--environment',
        'production'
      );

      expect(await flags(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel flags sdk-keys add` is deprecated. Use `vercel flags sdk-keys create`.'
      );
    });

    it('does not warn when invoked as create', async () => {
      useCreation();
      client.setArgv(
        'flags',
        'sdk-keys',
        'create',
        '--type',
        'server',
        '--environment',
        'production'
      );

      expect(await flags(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });
  });
});
