import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { createTeam, useTeam } from '../../../mocks/team';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import { quoteSuggestionToken } from '../../../../src/util/agent-output';
import aiGateway from '../../../../src/commands/ai-gateway';

const KEY = 'sk-test-fake-9876';
const LITERAL = 'sk-live-LITERAL-0123456789';
let team: string;
let requests: Array<{ slug: unknown; body: Record<string, unknown> }>;

function useUpdate(error?: { status: number; code: string; message?: string }) {
  client.scenario.patch('/ai-gateway/private-providers', (req, res) => {
    requests.push({ slug: req.query.providerSlug, body: req.body });
    if (error) {
      res.status(error.status).json({ error: { message: KEY, ...error } });
      return;
    }
    const { credentials, ...changes } = req.body;
    res.json({
      providerSlug: req.query.providerSlug,
      compat: 'openai',
      status: 'active',
      lastFourChars: credentials ? '9876' : 'abcd',
      ...changes,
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
    'update',
    ...argv
  );
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

describe('ai-gateway private-inference providers update', () => {
  beforeEach(() => {
    useUser();
    const created = useTeam('team_acme');
    team = created.slug;
    client.config.currentTeam = created.id;
    requests = [];
  });

  it('replaces the API key from stdin and shows only its masked form', async () => {
    useUpdate();

    expect(await run('acme --api-key -', `${KEY}\n`)).toBe(0);
    expect(requests).toEqual([{ slug: 'acme', body: { credentials: KEY } }]);
    expect(stderr()).toBe(
      '✓ Updated         acme\n' +
        '  API Key         ••••9876\n' +
        '\n  Check the models it serves now:\n' +
        '    vercel ai-gateway private-inference providers discover acme\n'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:api-key', value: '[REDACTED]' },
    ]);
  });

  it('sends only the changed fields and prints JSON', async () => {
    useUpdate();
    const line = 'acme --connection-type anthropic --no-zdr --no-enable --json';

    expect(await run(line)).toBe(0);
    expect(requests[0].body).toEqual({
      compat: 'anthropic',
      zeroDataRetention: false,
      status: 'inactive',
    });
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'updated',
      privateProvider: { providerSlug: 'acme', compat: 'anthropic' },
      next: [
        {
          command: 'vercel ai-gateway private-inference providers inspect acme',
        },
      ],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:connection-type', value: 'anthropic' },
      { key: 'flag:no-zdr', value: 'TRUE' },
      { key: 'flag:no-enable', value: 'TRUE' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it.each([
    ['acme', 'without a change. Pass at least one option.'],
    ['acme --enable --no-enable', "Can't use --enable with --no-enable."],
    ['acme --zdr --no-zdr', "Can't use --zdr with --no-zdr."],
    ['acme --name', 'requires argument'],
    ['a/b --zdr', 'A slug uses 1-64 letters'],
    ['acme --api-key -', 'Stdin is a terminal.'],
    [
      'acme --base-url http://vllm.example.com --connection-type OpenAI --icon-url http://example.com/i.png',
      "Can't update private provider acme. 3 options are invalid.",
    ],
    ['acme --zdr=false', "--zdr doesn't take a value. Use --zdr or --no-zdr."],
    ['acme --no-zdr=true', "--no-zdr doesn't take a value. Use --zdr"],
    ['acme --enable=false', "--enable doesn't take a value. Use --enable"],
    ['acme --no-enable=false', "--no-enable doesn't take a value."],
  ])('rejects %s before any request', async (line, message) => {
    useUpdate();

    expect(await run(line)).toBe(2);
    expect(requests).toEqual([]);
    expect(stderr()).toContain(message);
  });

  it('explains a provider that does not exist', async () => {
    useUpdate({ status: 404, code: 'private_provider_not_found' });

    expect(await run('acme --enable')).toBe(1);
    expect(stderr()).toContain("Couldn't find private provider acme in");
    expect(stderr()).toContain(
      'vercel ai-gateway private-inference providers list'
    );
  });

  it('sends a connection type the CLI does not know and names the option when the API rejects it', async () => {
    const message =
      "Invalid enum value. Expected 'openai' | 'anthropic', received 'gemini'";
    useUpdate({ status: 400, code: 'invalid_request', message });

    expect(await run('acme --connection-type gemini')).toBe(2);
    expect(requests).toEqual([{ slug: 'acme', body: { compat: 'gemini' } }]);
    expect(stderr()).toContain(
      "Can't update private provider acme. 1 option is invalid.\n" +
        '  --connection-type  Use a connection type the API accepts, such as openai, openai-responses, open-responses, or anthropic.\n' +
        `  Vercel API         ${message} (400)\n`
    );
    expect(stderr()).toContain(
      'vercel ai-gateway private-inference providers update --help'
    );
  });

  it('reports a connection type the API rejects in JSON', async () => {
    const message = "Invalid enum value. Expected 'openai', received 'gemini'";
    useUpdate({ status: 400, code: 'invalid_request', message });

    expect(await run('acme --connection-type gemini --json')).toBe(2);
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't update private provider acme. 1 option is invalid.",
      data: {
        httpStatus: 400,
        remoteMessage: message,
        issues: [{ field: 'connection-type', reason: 'invalid_arguments' }],
      },
    });
  });

  it('names --base-url when the API refuses the URL', async () => {
    useUpdate({
      status: 400,
      code: 'invalid_base_url',
      message: 'Base URL must point to a publicly reachable https endpoint.',
    });

    expect(await run('acme --base-url https://10.0.0.1/v1 --json')).toBe(2);
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'invalid_arguments',
      data: {
        httpStatus: 400,
        remoteMessage:
          'Base URL must point to a publicly reachable https endpoint.',
        issues: [
          {
            field: 'base-url',
            message:
              'Use an https URL on a public host, not one that resolves to a private, loopback, or link-local address.',
          },
        ],
      },
    });
  });

  it("names --base-url without the API's message when the request carried a key", async () => {
    useUpdate({ status: 400, code: 'invalid_base_url' });

    expect(
      await run('acme --base-url https://10.0.0.1/v1 --api-key -', KEY)
    ).toBe(2);
    expect(stderr()).toContain(
      "Can't update private provider acme. 1 option is invalid.\n" +
        '  --base-url      Use an https URL on a public host, not one that resolves to a private, loopback, or link-local address.\n'
    );
    expect(stderr()).not.toContain('Vercel API');
    expect(stderr()).not.toContain(KEY);
  });

  it("never shows the API's message when the request carried a key", async () => {
    useUpdate({ status: 400, code: 'invalid_request' });

    expect(await run('acme --api-key -', KEY)).toBe(1);
    expect(stderr()).toContain(
      "Couldn't update private provider acme. The API rejected its settings."
    );
    expect(stderr()).not.toContain(KEY);
  });

  it('reports a 500 as an unknown outcome and suggests inspecting', async () => {
    useUpdate({ status: 500, code: 'internal_error' });

    expect(await run('acme --enable --json')).toBe(1);
    expect(requests).toHaveLength(1);
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'unknown_outcome',
      message:
        "Can't confirm whether private provider acme was updated. The API failed to respond.",
      retryable: false,
      next: [
        {
          command: 'vercel ai-gateway private-inference providers inspect acme',
        },
      ],
      data: { remote: 'unknown', httpStatus: 500 },
    });
  });

  it('names the team on a permission error with --json', async () => {
    useUpdate({ status: 403, code: 'forbidden' });

    expect(await run('acme --zdr --json')).toBe(1);
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'permission_denied',
      message: `Your role on ${team} can't update private providers.`,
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
      useUpdate();
      const fetch = vi.spyOn(client, 'fetch');

      expect(await run(`acme --zdr ${option}${json}`)).toBe(2);
      expect(fetch).not.toHaveBeenCalled();
      expect(client.stdout.getFullOutput()).not.toContain(LITERAL);
      expect(stderr()).not.toContain(LITERAL);
      expect(stderr()).toContain(
        "Can't update private provider acme. --api-key takes only -, never the key itself."
      );
      expect(stderr()).toContain(
        'vercel ai-gateway private-inference providers update acme --api-key -'
      );
    });

    it('keeps --api-key -, never the key, in the missing scope retry commands', async () => {
      useUpdate();
      vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });
      vi.spyOn(console, 'log').mockImplementation(() => {});

      await expect(run('acme --api-key -', KEY)).rejects.toThrow(
        'process.exit'
      );
      const stdout = client.stdout.getFullOutput();
      expect(requests).toEqual([]);
      expect(stdout + stderr()).not.toContain(KEY);
      const { reason, next } = JSON.parse(stdout);
      expect(reason).toBe('missing_scope');
      expect(next.map((step: { command: string }) => step.command)).toContain(
        `vercel ai-gateway private-inference providers update acme --api-key - --scope ${quoteSuggestionToken(team)}`
      );
    });
  });
});
