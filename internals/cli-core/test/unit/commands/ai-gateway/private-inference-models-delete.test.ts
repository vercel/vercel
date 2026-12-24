import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';

const codes: Record<number, string> = {
  400: 'bad_request',
  403: 'forbidden',
  429: 'rate_limited',
};

/** Serves the model `llama-70b` and records each delete; `status` fails it. */
function useModel(status = 204) {
  const deleted: unknown[] = [];
  client.scenario.get('/ai-gateway/private-models/get', (req, res) => {
    if (req.query.privateModelSlug === 'llama-70b') {
      res.json({ privateModelSlug: 'llama-70b', privateProviderSlug: 'vllm' });
    } else {
      res.status(404).json({
        error: { code: 'private_model_not_found', message: 'Not found' },
      });
    }
  });
  client.scenario.delete('/ai-gateway/private-models', (req, res) => {
    deleted.push(req.query.privateModelSlug);
    if (status === 204) {
      res.status(204).end();
    } else {
      const code = codes[status] ?? 'internal_error';
      res.status(status).json({ error: { code, message: 'No' } });
    }
  });
  return deleted;
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'private-inference', 'models', ...args);
  return aiGateway(client);
}

const effects = [
  'Deletes the private model llama-70b.',
  'Requests to private/llama-70b will fail.',
  'This cannot be undone.',
];

describe('ai-gateway private-inference models delete', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('previews the model and deletes it once a person confirms', async () => {
    const deleted = useModel();
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    expect(await run('delete', 'llama-70b')).toBe(0);
    expect(confirm).toHaveBeenCalledWith(
      'Delete private model llama-70b?',
      false
    );
    expect(deleted).toEqual(['llama-70b']);
    expect(stderr()).toContain(
      `  Private Model   acme/llama-70b\n\n${effects.map(line => `  ${line}\n`).join('')}`
    );
    expect(stderr()).toContain(
      '✓ Deleted         llama-70b\n' +
        '  Model ID        private/llama-70b\n\n' +
        '  List the remaining private models:\n' +
        '    vercel ai-gateway private-inference models list\n'
    );
  });

  it('deletes nothing when the person declines', async () => {
    const deleted = useModel();
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

    expect(await run('delete', 'llama-70b')).toBe(130);
    expect(deleted).toEqual([]);
    expect(stderr()).toContain('Canceled. Nothing was changed.');
  });

  it('deletes as rm with --confirm-name and prints JSON', async () => {
    const deleted = useModel();
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(
      await run('rm', 'llama-70b', '--confirm-name', 'llama-70b', '--json')
    ).toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual(['llama-70b']);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'deleted',
      privateModel: {
        privateModelSlug: 'llama-70b',
        gatewayModelId: 'private/llama-70b',
      },
      next: [{ command: 'vercel ai-gateway private-inference models list' }],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:delete', value: 'rm' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('stops an agent without --confirm-name, with the command to run', async () => {
    const deleted = useModel();
    client.isAgent = true;
    client.nonInteractive = true;

    expect(await run('delete', 'llama-70b')).toBe(2);
    expect(deleted).toEqual([]);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
      data: { noun: 'private model', target: 'llama-70b', effects },
      next: [
        {
          command:
            'vercel ai-gateway private-inference models delete llama-70b --confirm-name llama-70b',
        },
      ],
    });
  });

  it('still takes --yes from a script, with a warning', async () => {
    const deleted = useModel();
    client.stdin.isTTY = false;
    client.stdout.isTTY = false;

    expect(await run('delete', 'llama-70b', '--yes')).toBe(0);
    expect(deleted).toEqual(['llama-70b']);
    expect(stderr()).toContain(
      '--yes is deprecated for this command. Use --confirm-name llama-70b.'
    );
    // Scripts read the deleted slug from stdout.
    expect(client.stdout.getFullOutput()).toBe('llama-70b\n');
  });

  it('reports a missing model and deletes nothing', async () => {
    const deleted = useModel();

    expect(await run('delete', 'gone', '--confirm-name', 'gone')).toBe(1);
    expect(deleted).toEqual([]);
    expect(stderr()).toContain(
      `${chars.fatal} Couldn't find private model gone in acme.\n\n` +
        '  List private models:\n' +
        '    vercel ai-gateway private-inference models list\n'
    );
  });

  it('names the role it takes when the API refuses', async () => {
    useModel(403);

    expect(
      await run('delete', 'llama-70b', '--confirm-name', 'llama-70b', '--json')
    ).toBe(1);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(JSON.parse(stderr())).toMatchObject({
      status: 'error',
      reason: 'permission_denied',
      message: "Your role on acme can't delete private models.",
    });
  });

  it('reports a rate limit as rate_limited, without retrying', async () => {
    const deleted = useModel(429);

    expect(
      await run('delete', 'llama-70b', '--confirm-name', 'llama-70b', '--json')
    ).toBe(1);
    expect(deleted).toEqual(['llama-70b']);
    expect(JSON.parse(stderr())).toMatchObject({
      status: 'error',
      reason: 'rate_limited',
      message: 'Too many requests to the Vercel API. Try again later.',
    });
  });

  it("keeps the API's message in a detail row on another 4xx", async () => {
    useModel(400);

    expect(
      await run('delete', 'llama-70b', '--confirm-name', 'llama-70b')
    ).toBe(1);
    expect(stderr()).toContain(
      `${chars.fatal} Failed to delete private model llama-70b.\n` +
        '  Vercel API      No (400)\n'
    );
  });

  it('takes the Model ID private/<slug> too', async () => {
    const deleted = useModel();

    expect(
      await run('delete', 'private/llama-70b', '--confirm-name', 'llama-70b')
    ).toBe(0);
    expect(deleted).toEqual(['llama-70b']);
  });

  it('reports an unknown outcome on a server error, without retrying', async () => {
    const deleted = useModel(500);

    expect(
      await run('delete', 'llama-70b', '--confirm-name', 'llama-70b', '--json')
    ).toBe(1);
    expect(deleted).toEqual(['llama-70b']);
    expect(JSON.parse(stderr())).toMatchObject({
      reason: 'unknown_outcome',
      message: "Can't confirm whether private model llama-70b was deleted.",
      retryable: false,
      data: { remote: 'unknown' },
      next: [
        {
          command:
            'vercel ai-gateway private-inference models inspect llama-70b',
        },
      ],
    });
  });

  it('rejects an invalid slug before any request', async () => {
    const deleted = useModel();

    expect(await run('delete', 'private/no/slashes')).toBe(2);
    expect(deleted).toEqual([]);
    expect(stderr()).toContain(
      `${chars.fatal} vercel ai-gateway private-inference models delete takes one private model slug or private/<slug>.`
    );
  });
});
