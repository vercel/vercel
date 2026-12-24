import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import { quoteSuggestionToken } from '../../../../src/util/agent-output';
import aiGateway from '../../../../src/commands/ai-gateway';

const KEY = 'sk-test-fake-wxyz';
const LITERAL = 'sk-live-LITERAL-0123456789';
const URL = 'https://vllm.example.com/v1';
let requests: Record<string, unknown>[];

function useCreate(error?: { status: number; code: string }) {
  client.scenario.post('/ai-gateway/private-providers', (req, res) => {
    requests.push(req.body);
    if (error) {
      res.status(error.status).json({ error: { ...error, message: KEY } });
      return;
    }
    // Echoes the key back, so the tests prove the CLI never prints it.
    res.status(201).json({
      zeroDataRetention: false,
      status: 'active',
      lastFourChars: 'wxyz',
      ...req.body,
    });
  });
}

function run(line: string, stdin?: string) {
  if (stdin !== undefined) {
    client.stdin.isTTY = false;
    client.stdin.end(stdin);
  }
  const argv = line.split(' ');
  client.setArgv(
    'ai-gateway',
    'private-inference',
    'providers',
    'create',
    ...argv
  );
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());
const stderrJson = () => JSON.parse(stderr().trim().split('\n').pop()!);

describe('ai-gateway private-inference providers create', () => {
  beforeEach(() => {
    vi.stubEnv('CI', '');
    useUser();
    client.config.currentTeam = useTeam('team_acme').id;
    requests = [];
  });

  it('creates from options with the API key on stdin', async () => {
    useCreate();

    expect(await run(`acme --base-url ${URL} --api-key -`, `${KEY}\n`)).toBe(0);
    expect(requests).toEqual([
      {
        providerSlug: 'acme',
        displayName: 'acme',
        baseUrl: URL,
        compat: 'openai',
        credentials: KEY,
      },
    ]);
    expect(stderr()).toBe(
      '✓ Created         acme\n' +
        '  Connection Type OpenAI Chat Completions (openai)\n' +
        `  Base URL        ${URL}\n` +
        '  API Key         ••••wxyz\n' +
        '  Status          Active\n' +
        '\n  Find the models it serves:\n' +
        '    vercel ai-gateway private-inference providers discover acme\n'
    );
    expect(client.stdout.getFullOutput()).toBe('acme\n');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:base-url', value: '[REDACTED]' },
      { key: 'option:api-key', value: '[REDACTED]' },
    ]);
  });

  it('sends every option and prints only JSON, never the key', async () => {
    useCreate();
    const line = `acme --base-url ${URL} --connection-type anthropic --name Acme --icon-url https://example.com/i.png --zdr --no-enable --api-key - --json`;

    expect(await run(line, KEY)).toBe(0);
    expect(requests[0]).toEqual({
      providerSlug: 'acme',
      displayName: 'Acme',
      baseUrl: URL,
      compat: 'anthropic',
      credentials: KEY,
      iconUrl: 'https://example.com/i.png',
      zeroDataRetention: true,
      status: 'inactive',
    });
    const stdout = client.stdout.getFullOutput();
    expect(JSON.parse(stdout)).toMatchObject({
      outcome: 'created',
      privateProvider: { providerSlug: 'acme', status: 'inactive' },
      next: [
        {
          argv: [
            'vercel',
            'ai-gateway',
            'private-inference',
            'providers',
            'update',
            'acme',
            '--enable',
          ],
        },
        {
          argv: [
            'vercel',
            'ai-gateway',
            'private-inference',
            'providers',
            'inspect',
            'acme',
          ],
        },
      ],
    });
    expect(stdout).not.toContain(KEY);
    expect(stderr()).toBe('');
  });

  it('asks for missing input in a terminal and masks the API key', async () => {
    useCreate();
    const exitCode = run('acme');
    await expect(client.stderr).toOutput('Base URL?');
    client.stdin.write(`${URL}\n`);
    await expect(client.stderr).toOutput('OpenAI Chat Completions (default)');
    client.events.keypress('down');
    client.events.keypress('enter');
    await expect(client.stderr).toOutput('API key?');
    client.stdin.write(`${KEY}\n`);

    expect(await exitCode).toBe(0);
    expect(requests[0]).toMatchObject({
      baseUrl: URL,
      compat: 'openai-responses',
      credentials: KEY,
    });
    expect(stderr()).toContain(
      'Run this again without prompts:\n    vercel ai-gateway private-inference providers create acme --base-url <URL> --connection-type openai-responses --api-key -'
    );
    expect(stderr()).not.toContain(KEY);
  });

  it('names the missing options in non-interactive mode', async () => {
    useCreate();
    client.nonInteractive = true;

    expect(await run('acme --json')).toBe(2);
    expect(requests).toEqual([]);
    expect(stderrJson()).toMatchObject({
      status: 'action_required',
      reason: 'missing_arguments',
      message:
        "Can't create private provider acme without --base-url and --api-key in non-interactive mode.",
      next: [
        {
          command:
            'vercel ai-gateway private-inference providers create acme --base-url <URL> --api-key -',
        },
      ],
    });
  });

  it.each([
    [`a/b --base-url ${URL}`, 'A slug uses 1-64 letters'],
    [`acme --base-url ${URL} --api-key -`, 'Stdin is a terminal.'],
    [
      `acme --base-url http://vllm.example.com --connection-type OpenAI --icon-url http://example.com/i.png --api-key ${KEY}`,
      "Can't create private provider acme. 3 options are invalid.",
    ],
    [
      `acme --base-url ${URL} --zdr=false --api-key -`,
      "--zdr doesn't take a value. Pass it on its own, or leave it out.",
    ],
  ])('rejects %s before any request', async (line, message) => {
    useCreate();

    expect(await run(line)).toBe(2);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(message);
    expect(stderr()).not.toContain(KEY);
  });

  it.each([
    [409, 'private_provider_exists', 'It already exists in', 'update acme'],
    [
      429,
      'private_provider_limit_reached',
      'has reached its limit of private providers.',
      'providers list',
    ],
    [403, 'forbidden', "can't create private providers.", 'such as Member'],
    [400, 'invalid_request', 'The API rejected its settings.', 'acme'],
  ])('maps %s %s', async (status, code, message, next) => {
    useCreate({ status, code });

    expect(await run(`acme --base-url ${URL} --api-key -`, KEY)).toBe(1);
    expect(requests).toHaveLength(1);
    expect(stderr()).toContain(message);
    expect(stderr()).toContain(next);
    expect(stderr()).not.toContain(KEY);
  });

  it('names --connection-type when the API rejects one the CLI does not know', async () => {
    useCreate({ status: 400, code: 'invalid_request' });

    const line = `acme --base-url ${URL} --connection-type gemini --api-key -`;
    expect(await run(line, KEY)).toBe(2);
    expect(requests).toMatchObject([{ compat: 'gemini' }]);
    expect(stderr()).toContain(
      "Can't create private provider acme. 1 option is invalid.\n" +
        '  --connection-type  Use a connection type the API accepts, such as openai, openai-responses, open-responses, or anthropic.\n'
    );
    expect(stderr()).not.toContain(KEY);
  });

  it('reports a server error as an unknown outcome', async () => {
    useCreate({ status: 500, code: 'internal' });

    expect(await run(`acme --base-url ${URL} --api-key - --json`, KEY)).toBe(1);
    expect(stderrJson()).toMatchObject({
      reason: 'unknown_outcome',
      message: `Can't confirm whether private provider acme was created. The API failed to respond.`,
      retryable: false,
      data: { remote: 'unknown', httpStatus: 500 },
      next: [
        {
          command: 'vercel ai-gateway private-inference providers inspect acme',
        },
      ],
    });
  });

  describe('in an agent run with several teams and no scope', () => {
    beforeEach(() => {
      createTeam('team_other');
      client.cwd = setupTmpDir();
      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it.each([
      ['', `--api-key ${LITERAL}`],
      [' --json', `--api-key=${LITERAL}`],
    ])('refuses a literal key%s before the scope or any request', async (json, option) => {
      useCreate();
      const fetch = vi.spyOn(client, 'fetch');

      expect(await run(`acme --base-url ${URL} ${option}${json}`)).toBe(2);
      expect(fetch).not.toHaveBeenCalled();
      expect(client.stdout.getFullOutput()).not.toContain(LITERAL);
      expect(stderr()).not.toContain(LITERAL);
      expect(stderr()).toContain(
        "Can't create private provider acme. --api-key takes only -, never the key itself."
      );
      expect(stderr()).toContain(
        'vercel ai-gateway private-inference providers create acme --base-url <URL> --api-key -'
      );
    });

    it('keeps --api-key -, never the key, in the missing scope retry commands', async () => {
      useCreate();
      vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(
        run(`acme --base-url ${URL} --api-key -`, KEY)
      ).rejects.toThrow('process.exit');
      const stdout = client.stdout.getFullOutput();
      expect(requests).toEqual([]);
      expect(stdout + stderr()).not.toContain(KEY);
      const { reason, choices, next } = JSON.parse(stdout);
      expect(reason).toBe('missing_scope');
      const team = choices.find(({ id }: { id: string }) => id === 'team_acme');
      expect(next.map((step: { command: string }) => step.command)).toContain(
        `vercel ai-gateway private-inference providers create acme --base-url ${URL} --api-key - --scope ${quoteSuggestionToken(team.name)}`
      );
    });
  });
});
