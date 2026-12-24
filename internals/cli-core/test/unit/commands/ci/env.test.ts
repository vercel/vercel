import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createCiGitRepo } from '../../../mocks/ci';
import ci from '../../../../src/commands/ci';

const VARIABLES_PATH = '/v1/env/ci/repository-variables';

const REPO = {
  provider: 'github',
  organizationId: 'vercel',
  repository: 'next.js',
};

const SECRET = {
  key: 'API_TOKEN',
  visibility: 'secret',
  createdAt: Date.parse('2026-11-01T00:00:00Z'),
  updatedAt: Date.parse('2026-11-02T00:00:00Z'),
  createdBy: 'user_1',
  updatedBy: 'user_1',
  hasValue: true,
};

// The API returns the value of a Config variable; the CLI must drop it.
const CONFIG = {
  ...SECRET,
  key: 'API_URL',
  visibility: 'config',
  value: 'https://config-value.example.com',
};

type ApiError = { status: number; code: string };

function useVariables(
  options: {
    variables?: object[];
    listError?: ApiError;
    writeError?: ApiError;
  } = {}
) {
  const calls = {
    listQuery: undefined as Record<string, unknown> | undefined,
    writes: [] as Array<{ method: string; body: Record<string, unknown> }>,
  };
  const fail = (res: any, error: ApiError) => {
    res.setHeader('retry-after', '0');
    res.status(error.status).json({
      error: { code: error.code, message: 'Remote message with s3cr3t.' },
    });
  };
  client.scenario.get(VARIABLES_PATH, (req, res) => {
    calls.listQuery = req.query;
    if (options.listError) return fail(res, options.listError);
    res.json({ variables: options.variables ?? [SECRET, CONFIG] });
  });
  for (const method of ['post', 'patch', 'delete'] as const) {
    client.scenario[method](VARIABLES_PATH, (req, res) => {
      calls.writes.push({ method, body: req.body });
      if (options.writeError) return fail(res, options.writeError);
      if (method === 'delete') return res.status(204).end();
      const { key, value, visibility = 'secret' } = req.body;
      res.status(method === 'post' ? 201 : 200).json({
        ...SECRET,
        key,
        visibility,
        ...(visibility === 'config' && { value }),
      });
    });
  }
  return calls;
}

function stdoutJson() {
  return JSON.parse(client.stdout.getFullOutput());
}

function allOutput() {
  return stripAnsi(
    client.stdout.getFullOutput() + client.stderr.getFullOutput()
  );
}

describe('ci env', () => {
  beforeEach(() => {
    vi.stubEnv('CI', '');
    useUser();
    client.cwd = createCiGitRepo().cwd;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  function addUpstream() {
    execFileSync(
      'git',
      ['remote', 'add', 'upstream', 'https://github.com/acme/app.git'],
      { cwd: client.cwd }
    );
  }

  describe('routing', () => {
    it('names an unknown subcommand and exits 2', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'bogus');

      expect(await ci(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('Unknown command bogus for vercel ci env.');
      expect(stderr).toContain('vercel ci env --help');
      expect(calls.listQuery).toBeUndefined();
    });

    it('reports an unknown subcommand as structured JSON', async () => {
      useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'bogus');

      expect(await ci(client)).toBe(2);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'unknown_command',
        next: [{ command: 'vercel ci env --help' }],
      });
    });

    it.each([
      'list',
      'add',
      'update',
      'remove',
    ])('reports an unknown %s option as structured JSON', async subcommand => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', subcommand, 'API_TOKEN', '--not-an-option');

      expect(await ci(client)).toBe(2);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
        message: expect.stringContaining('--not-an-option'),
      });
      expect(calls.listQuery).toBeUndefined();
      expect(calls.writes).toHaveLength(0);
    });

    it('rejects --type on update, which cannot change the type', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'update', 'API_TOKEN', '--type', 'config');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining('--type'),
      });
    });
  });

  // A script or CI job is not `--non-interactive` and not an agent, but it
  // has no terminal, so a prompt would read whatever is piped in and echo it.
  describe.each([
    'piped stdin',
    'redirected stderr',
    'CI',
  ] as const)('without a terminal (%s)', mode => {
    beforeEach(() => {
      if (mode === 'piped stdin') client.stdin.isTTY = false;
      if (mode === 'redirected stderr') client.stderr.isTTY = false;
      if (mode === 'CI') vi.stubEnv('CI', '1');
    });

    it.each([
      'add',
      'update',
    ] as const)('%s fails without a value instead of prompting', async verb => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.setArgv('ci', 'env', verb, 'API_TOKEN');

      expect(await ci(client)).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('without a value in non-interactive mode');
      expect(stderr).toContain(`vercel ci env ${verb} API_TOKEN --value -`);
    });

    it('add fails without a name instead of prompting', async () => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.setArgv('ci', 'env', 'add', '--value', 's3cr3t');

      expect(await ci(client)).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'without a name in non-interactive mode'
      );
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it('remove stops for approval instead of prompting', async () => {
      const calls = useVariables();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN');

      expect(await ci(client)).toBe(2);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        "Can't remove Vercel CI environment variable API_TOKEN without approval."
      );
      expect(stderr).toContain("its value can't be recovered.\n");
      expect(stderr).toContain(
        'Once a person approves, run:\n    vercel ci env remove API_TOKEN --confirm-name API_TOKEN'
      );
      expect(stderr).not.toContain('--yes');
    });

    it('remove runs with --confirm-name and prints the receipt', async () => {
      const calls = useVariables();
      client.setArgv(
        'ci',
        'env',
        'remove',
        'API_TOKEN',
        '--confirm-name',
        'API_TOKEN'
      );

      expect(await ci(client)).toBe(0);
      expect(calls.writes).toEqual([
        { method: 'delete', body: { ...REPO, key: 'API_TOKEN' } },
      ]);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toMatch(/✓ Removed\s+API_TOKEN/);
      expect(stderr).not.toContain('deprecated');
    });

    it('remove still takes --yes from a script, and says it is deprecated', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN', '--yes');

      expect(await ci(client)).toBe(0);
      expect(calls.writes).toEqual([
        { method: 'delete', body: { ...REPO, key: 'API_TOKEN' } },
      ]);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        '--yes is deprecated for this command. Use --confirm-name API_TOKEN.'
      );
      expect(stderr).toMatch(/✓ Removed\s+API_TOKEN/);
    });
  });

  describe('a value on stdin with the name missing', () => {
    it.each([
      'add',
      'update',
    ] as const)('%s never reads the piped value as the name', async verb => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.stdin.isTTY = false;
      client.setArgv('ci', 'env', verb, '--value', '-');
      const result = ci(client);
      client.stdin.end('s3cr3t-from-stdin\n');

      expect(await result).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(allOutput()).not.toContain('s3cr3t-from-stdin');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('without a name in non-interactive mode');
      expect(stderr).toContain(`vercel ci env ${verb} <NAME> --value -`);
    });

    it('keeps --remote and --type, but never a literal value, in the recovery command', async () => {
      addUpstream();
      useVariables();
      client.nonInteractive = true;
      client.setArgv(
        'ci',
        'env',
        'add',
        '--type',
        'config',
        '--remote',
        'upstream',
        '--value',
        's3cr3t'
      );

      expect(await ci(client)).toBe(2);
      expect(stdoutJson().next).toMatchObject([
        { command: 'vercel ci env add <NAME> --type config --remote upstream' },
      ]);
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it('does not prompt for the name even on a terminal', async () => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.setArgv('ci', 'env', 'add', '--value', '-');

      expect(await ci(client)).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
    });
  });

  describe('list', () => {
    it('prints names and types, never values', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'ls');

      expect(await ci(client)).toBe(0);
      expect(calls.listQuery).toMatchObject(REPO);
      const stdout = stripAnsi(client.stdout.getFullOutput());
      expect(stdout).toMatch(/Name\s+Type\s+Updated/);
      expect(stdout).toMatch(/API_TOKEN\s+Secret/);
      expect(stdout).toMatch(/API_URL\s+Config/);
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        /Repository\s+vercel\/next\.js/
      );
      expect(allOutput()).not.toContain('config-value');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:list', value: 'ls' },
      ]);
    });

    it('prints a tab-separated table with ISO times when stdout is piped', async () => {
      useVariables();
      client.stdout.isTTY = false;
      client.setArgv('ci', 'env', 'list');

      expect(await ci(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        [
          'Name\tType\tUpdated',
          'API_TOKEN\tSecret\t2026-11-02T00:00:00.000Z',
          'API_URL\tConfig\t2026-11-02T00:00:00.000Z',
          '',
        ].join('\n')
      );
    });

    it('returns the variables without values as JSON', async () => {
      useVariables();
      client.setArgv('ci', 'env', 'list', '--json');

      expect(await ci(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toBe('');
      const { value: _value, ...config } = CONFIG;
      expect(stdoutJson()).toEqual({
        variables: [SECRET, config],
        pagination: { next: null },
      });
    });

    it('reports the result with a status in non-interactive mode', async () => {
      useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'list');

      expect(await ci(client)).toBe(0);
      expect(stdoutJson()).toMatchObject({
        status: 'ok',
        message: 'Found 2 Vercel CI environment variables.',
      });
      expect(allOutput()).not.toContain('config-value');
    });

    it('says how to add the first variable when there are none', async () => {
      useVariables({ variables: [] });
      client.setArgv('ci', 'env', 'list');

      expect(await ci(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        'No Vercel CI environment variables for vercel/next.js.'
      );
      expect(stderr).toContain('vercel ci env add <NAME>');
    });

    it('rejects arguments', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'list', 'API_TOKEN');

      expect(await ci(client)).toBe(2);
      expect(stdoutJson()).toMatchObject({ reason: 'invalid_arguments' });
      expect(calls.listQuery).toBeUndefined();
    });

    it('uses the repository of --remote and keeps it in the next command', async () => {
      addUpstream();
      const calls = useVariables({ variables: [] });
      client.setArgv('ci', 'env', 'list', '--remote', 'upstream');

      expect(await ci(client)).toBe(0);
      expect(calls.listQuery).toMatchObject({
        organizationId: 'acme',
        repository: 'app',
      });
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'vercel ci env add <NAME> --remote upstream'
      );
    });

    it('requires --remote with multiple remotes in non-interactive mode', async () => {
      addUpstream();
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'list');

      expect(await ci(client)).toBe(2);
      expect(calls.listQuery).toBeUndefined();
      expect(stdoutJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringMatching(
          /^Can't list Vercel CI environment variables\. Found multiple Git remotes\./
        ),
      });
    });

    it.each([
      [403, 'forbidden', 'permission_denied', "don't have permission"],
      [404, 'ENV_CONFLICT', 'not_found', "Couldn't find vercel/next.js"],
      [429, 'rate_limited', 'rate_limited', 'Too many requests'],
      [500, 'internal', 'api_error', 'Failed to list'],
    ])('maps a %s response to %s', async (status, code, reason, copy) => {
      useVariables({ listError: { status, code } });
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'list');

      expect(await ci(client)).toBe(1);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason,
        message: expect.stringContaining(copy),
      });
      expect(allOutput()).not.toContain('Remote message');
    });
  });

  describe('add', () => {
    it('adds a Secret by default and never echoes the value', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', 's3cr3t');

      expect(await ci(client)).toBe(0);
      expect(calls.writes).toEqual([
        {
          method: 'post',
          body: {
            ...REPO,
            key: 'API_TOKEN',
            value: 's3cr3t',
            visibility: 'secret',
          },
        },
      ]);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toMatch(/✓ Added\s+API_TOKEN/);
      expect(stderr).toMatch(/Repository\s+vercel\/next\.js/);
      expect(stderr).toMatch(/Type\s+Secret/);
      expect(allOutput()).not.toContain('s3cr3t');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:value', value: '[REDACTED]' },
      ]);
    });

    it('adds a Config variable with --type config', async () => {
      const calls = useVariables();
      client.setArgv(
        'ci',
        'env',
        'add',
        'API_URL',
        '--type',
        'config',
        '--value=https://api.example.com',
        '--json'
      );

      expect(await ci(client)).toBe(0);
      expect(calls.writes[0].body).toMatchObject({
        key: 'API_URL',
        visibility: 'config',
        value: 'https://api.example.com',
      });
      const result = stdoutJson();
      expect(result).toMatchObject({
        variable: { key: 'API_URL', visibility: 'config' },
        outcome: 'added',
        next: [{ command: 'vercel ci env list' }],
      });
      expect(result.variable).not.toHaveProperty('value');
      expect(allOutput()).not.toContain('api.example.com');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:type', value: 'config' },
        { key: 'option:value', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
      ]);
    });

    it('reads the value from stdin with --value -, dropping one trailing newline', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', '-');
      const result = ci(client);
      client.stdin.end('line one\nline two\n');

      expect(await result).toBe(0);
      expect(calls.writes[0].body).toMatchObject({
        key: 'API_TOKEN',
        value: 'line one\nline two',
      });
      expect(stdoutJson()).toMatchObject({ status: 'ok', outcome: 'added' });
      expect(allOutput()).not.toContain('line one');
    });

    it('rejects --value - when nothing is piped in', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', '-');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        '--value - reads the value from stdin'
      );
    });

    it('rejects an empty value from stdin', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', '-');
      const result = ci(client);
      client.stdin.end('\n');

      expect(await result).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({ reason: 'missing_value' });
    });

    it('prompts for a masked Secret value', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'add', 'API_TOKEN');
      const result = ci(client);

      await expect(client.stderr).toOutput('Value?');
      client.stdin.write('hunter2\n');

      expect(await result).toBe(0);
      expect(calls.writes[0].body).toMatchObject({ value: 'hunter2' });
      expect(allOutput()).not.toContain('hunter2');
    });

    it('prompts for the name when it is missing', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'add', '--value', 's3cr3t');
      const result = ci(client);

      await expect(client.stderr).toOutput('Name?');
      client.stdin.write('API_TOKEN\n');

      expect(await result).toBe(0);
      expect(calls.writes[0].body).toMatchObject({ key: 'API_TOKEN' });
    });

    it('fails without a name in non-interactive mode', async () => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', '--value', 's3cr3t');

      expect(await ci(client)).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'missing_name',
        next: [{ command: 'vercel ci env add <NAME>' }],
      });
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it('fails without a value in non-interactive mode, pointing to stdin', async () => {
      const calls = useVariables();
      const text = vi.spyOn(client.input, 'text');
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', 'API_URL', '--type', 'config');

      expect(await ci(client)).toBe(2);
      expect(text).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'missing_value',
        message:
          "Can't add Vercel CI environment variable API_URL without a value in non-interactive mode.",
        next: [
          { command: 'vercel ci env add API_URL --type config --value -' },
        ],
      });
    });

    it.each([
      ['1BAD', 'a leading digit'],
      ['api-token', 'a hyphen'],
      ['sk_live abc', 'a space'],
      ['A'.repeat(129), 'more than 128 characters'],
    ])('rejects the name %j (%s) without echoing it', async name => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', name, '--value', 's3cr3t');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining('The name is invalid.'),
      });
      expect(allOutput()).not.toContain(name);
    });

    it('rejects an unknown --type before any request', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv(
        'ci',
        'env',
        'add',
        'API_TOKEN',
        '--type',
        'sensitive',
        '--value',
        's3cr3t'
      );

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: '--type must be `secret` or `config`.',
      });
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:add', value: 'add' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:type', value: '[REDACTED]' },
        { key: 'option:value', value: '[REDACTED]' },
      ]);
    });

    it('rejects a value larger than 16 KB before any request', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv(
        'ci',
        'env',
        'add',
        'API_TOKEN',
        `--value=${'x'.repeat(16 * 1024 + 1)}`
      );

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining('larger than 16 KB'),
      });
    });

    it('rejects a second positional, which may be a misplaced value', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', 's3cr3t');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it('points to update when the name already exists', async () => {
      useVariables({ writeError: { status: 409, code: 'ENV_CONFLICT' } });
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', 's3cr3t');

      expect(await ci(client)).toBe(1);
      expect(stdoutJson()).toMatchObject({
        status: 'error',
        reason: 'conflict',
        message:
          "Can't add Vercel CI environment variable API_TOKEN. vercel/next.js already has a variable with that name.",
        next: [{ command: 'vercel ci env update API_TOKEN' }],
      });
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it.each([
      [400, 'env_key_reserved', 2, 'invalid_arguments', 'reserves that name'],
      [409, 'MAX_ENVS_EXCEEDED', 1, 'conflict', 'reached its limit'],
      [400, 'BAD_REQUEST', 1, 'api_error', 'Failed to add'],
    ])('maps a %s %s response to exit %s (%s)', async (status, code, exitCode, reason, copy) => {
      useVariables({ writeError: { status, code } });
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', 's3cr3t');

      expect(await ci(client)).toBe(exitCode);
      expect(stdoutJson()).toMatchObject({
        reason,
        message: expect.stringContaining(copy),
      });
      // The API's message can quote the request, which carried the value.
      expect(allOutput()).not.toContain('Remote message');
      expect(allOutput()).not.toContain('s3cr3t');
    });

    it('sends the request once and says to check after a server error', async () => {
      const calls = useVariables({
        writeError: { status: 500, code: 'internal' },
      });
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'add', 'API_TOKEN', '--value', 's3cr3t');

      expect(await ci(client)).toBe(1);
      expect(calls.writes).toHaveLength(1);
      expect(stdoutJson()).toMatchObject({
        reason: 'api_error',
        hint: 'The change may still have been applied.',
        next: [{ command: 'vercel ci env list' }],
      });
    });
  });

  describe('update', () => {
    it('replaces the value', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'update', 'API_TOKEN', '--value', 'n3w');

      expect(await ci(client)).toBe(0);
      expect(calls.writes).toEqual([
        { method: 'patch', body: { ...REPO, key: 'API_TOKEN', value: 'n3w' } },
      ]);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toMatch(/✓ Updated\s+API_TOKEN/);
      expect(stderr).toMatch(/Type\s+Secret/);
      expect(allOutput()).not.toContain('n3w');
    });

    it('always masks the prompted value', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'update', 'API_TOKEN');
      const result = ci(client);

      await expect(client.stderr).toOutput('Value?');
      client.stdin.write('hunter2\n');

      expect(await result).toBe(0);
      expect(calls.writes[0].body).toMatchObject({ value: 'hunter2' });
      expect(allOutput()).not.toContain('hunter2');
    });

    it('returns the updated variable as JSON', async () => {
      useVariables();
      client.setArgv(
        'ci',
        'env',
        'update',
        'API_TOKEN',
        '--value',
        'n3w',
        '--json'
      );

      expect(await ci(client)).toBe(0);
      expect(stdoutJson()).toMatchObject({
        variable: { key: 'API_TOKEN', visibility: 'secret' },
        outcome: 'updated',
      });
      expect(allOutput()).not.toContain('n3w');
    });

    it('fails without a value in non-interactive mode', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'update', 'API_TOKEN');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        reason: 'missing_value',
        next: [{ command: 'vercel ci env update API_TOKEN --value -' }],
      });
    });

    it('reports a variable that does not exist', async () => {
      useVariables({ writeError: { status: 404, code: 'id_not_found' } });
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'update', 'MISSING', '--value', 'n3w');

      expect(await ci(client)).toBe(1);
      expect(stdoutJson()).toMatchObject({
        reason: 'env_not_found',
        message:
          "Couldn't find Vercel CI environment variable MISSING for vercel/next.js.",
        next: [{ command: 'vercel ci env list' }],
      });
    });
  });

  describe('remove', () => {
    const QUESTION = 'Remove Vercel CI environment variable API_TOKEN?';

    it('removes after a person approves the preview', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'rm', 'API_TOKEN');
      const result = ci(client);

      await expect(client.stderr).toOutput(QUESTION);
      const preview = stripAnsi(client.stderr.getFullOutput());
      expect(preview).toMatch(/Environment Variable\s+API_TOKEN/);
      expect(preview).toContain(
        "Vercel CI runs of vercel/next.js stop receiving API_TOKEN, and its value can't be recovered."
      );
      expect(calls.writes).toHaveLength(0);
      client.stdin.write('y\n');

      expect(await result).toBe(0);
      expect(calls.writes).toEqual([
        { method: 'delete', body: { ...REPO, key: 'API_TOKEN' } },
      ]);
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        /✓ Removed\s+API_TOKEN/
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:remove', value: 'rm' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    });

    it('changes nothing and exits 130 when declined', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN');
      const result = ci(client);

      await expect(client.stderr).toOutput(QUESTION);
      client.stdin.write('n\n');

      expect(await result).toBe(130);
      expect(calls.writes).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Canceled. Nothing was changed.'
      );
    });

    it('skips the prompt with --confirm-name', async () => {
      const calls = useVariables();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv(
        'ci',
        'env',
        'remove',
        'API_URL',
        '--confirm-name',
        'API_URL',
        '--json'
      );

      expect(await ci(client)).toBe(0);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls.writes).toEqual([
        { method: 'delete', body: { ...REPO, key: 'API_URL' } },
      ]);
      const result = stdoutJson();
      expect(result).toMatchObject({
        variable: { key: 'API_URL', visibility: 'config' },
        outcome: 'removed',
        next: [{ command: 'vercel ci env list' }],
      });
      expect(result).not.toHaveProperty('warnings');
      expect(result.variable).not.toHaveProperty('value');
      expect(allOutput()).not.toContain('config-value');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('changes nothing when --confirm-name names another variable', async () => {
      const calls = useVariables();
      client.nonInteractive = true;
      client.setArgv(
        'ci',
        'env',
        'remove',
        'API_TOKEN',
        '--confirm-name',
        'API_URL'
      );

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        status: 'action_required',
        reason: 'invalid_arguments',
        message: expect.stringContaining('--confirm-name is "API_URL"'),
        next: [
          {
            command: 'vercel ci env remove API_TOKEN --confirm-name API_TOKEN',
          },
        ],
      });
    });

    it('lists the deprecated --yes in the warnings of a JSON result', async () => {
      const calls = useVariables();
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN', '--yes', '--json');

      expect(await ci(client)).toBe(0);
      expect(calls.writes).toHaveLength(1);
      expect(stdoutJson()).toMatchObject({
        outcome: 'removed',
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name API_TOKEN.',
          },
        ],
      });
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
    });

    it('never prompts with --json on a terminal', async () => {
      const calls = useVariables();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN', '--json');

      expect(await ci(client)).toBe(2);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'vercel ci env remove API_TOKEN --json --confirm-name API_TOKEN'
      );
    });

    it('stops without approval in non-interactive mode', async () => {
      const calls = useVariables();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN');

      expect(await ci(client)).toBe(2);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      expect(stdoutJson()).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'Vercel CI environment variable',
          target: 'API_TOKEN',
          effects: [
            "Vercel CI runs of vercel/next.js stop receiving API_TOKEN, and its value can't be recovered.",
          ],
        },
        next: [
          {
            command: 'vercel ci env remove API_TOKEN --confirm-name API_TOKEN',
            when: expect.stringMatching(/^Only after a human approves: /),
          },
        ],
      });
    });

    it("doesn't take --yes from an agent", async () => {
      const calls = useVariables();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN', '--yes');

      expect(await ci(client)).toBe(2);
      expect(calls.writes).toHaveLength(0);
      const payload = stdoutJson();
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
      });
      expect(payload.hint).toContain("--yes doesn't approve this command.");
      expect(payload.next[0].command).toBe(
        'vercel ci env remove API_TOKEN --confirm-name API_TOKEN'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:env', value: 'env' },
        { key: 'subcommand:remove', value: 'remove' },
        { key: 'argument:name', value: '[REDACTED]' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes_ignored' },
      ]);
    });

    it('reports a variable that does not exist before asking', async () => {
      const calls = useVariables();
      const confirm = vi.spyOn(client.input, 'confirm');
      client.setArgv('ci', 'env', 'remove', 'MISSING');

      expect(await ci(client)).toBe(1);
      expect(confirm).not.toHaveBeenCalled();
      expect(calls.writes).toHaveLength(0);
      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain(
        "Couldn't find Vercel CI environment variable MISSING for vercel/next.js."
      );
      expect(stderr).toContain('vercel ci env list');
    });

    it('keeps --remote in the commands it suggests', async () => {
      addUpstream();
      useVariables();
      client.nonInteractive = true;
      client.setArgv('ci', 'env', 'remove', 'API_TOKEN', '--remote=upstream');

      expect(await ci(client)).toBe(2);
      expect(stdoutJson().next).toMatchObject([
        {
          command:
            'vercel ci env remove API_TOKEN --remote=upstream --confirm-name API_TOKEN',
        },
      ]);
    });
  });
});
