import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import { autoRouter } from './routers-auto-fixtures';

vi.hoisted(() => {
  process.env.__VERCEL_FF_AI_GATEWAY_ROUTERS = '1';
  process.env.__VERCEL_FF_AI_GATEWAY_NAMED_AUTO_ROUTERS = '1';
});

let deleted: string[];
let deleteStatus: number;
let readStatus: number;

function useApi() {
  deleted = [];
  deleteStatus = 204;
  readStatus = 200;
  client.scenario.get('/ai-gateway/auto-router/routers/:slug', (req, res) => {
    if (readStatus !== 200) {
      res.status(readStatus).json({ error: { code: 'internal' } });
    } else if (req.params.slug === 'support') {
      res.json(autoRouter('support'));
    } else {
      res.status(404).json({ error: { code: 'vmc_not_found' } });
    }
  });
  client.scenario.delete(
    '/ai-gateway/auto-router/routers/:slug',
    (req, res) => {
      if (deleteStatus !== 204) {
        res.status(deleteStatus).json({ error: { code: 'forbidden' } });
        return;
      }
      deleted.push(req.params.slug);
      res.status(204).end();
    }
  );
}

function run(...args: string[]) {
  client.setArgv('ai-gateway', 'routers', 'auto', ...args);
  return aiGateway(client);
}

const stderr = () => stripAnsi(client.stderr.getFullOutput());

const effects = [
  'Deletes the auto router router/support.',
  'Requests to router/support will fail.',
];

describe('ai-gateway routers auto delete', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    useApi();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('previews the auto router and deletes it once a person confirms', async () => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);

    expect(await run('delete', 'support')).toBe(0);

    expect(confirm).toHaveBeenCalledWith('Delete auto router support?', false);
    expect(deleted).toEqual(['support']);
    expect(stderr()).toContain(effects.map(line => `  ${line}\n`).join(''));
    expect(stderr()).not.toContain('cannot be undone');
    expect(stderr()).toContain('✓ Deleted         router/support\n');
    expect(stderr()).toContain('vercel ai-gateway routers auto list');
  });

  it('deletes nothing when the person declines', async () => {
    vi.spyOn(client.input, 'confirm').mockResolvedValue(false);

    expect(await run('delete', 'support')).toBe(130);
    expect(deleted).toEqual([]);
  });

  it('deletes as rm with --confirm-name and prints JSON', async () => {
    expect(
      await run('rm', 'router/support', '--confirm-name', 'support', '--json')
    ).toBe(0);

    expect(deleted).toEqual(['support']);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      outcome: 'deleted',
      autoRouter: { modelId: 'router/support', slug: 'support' },
      next: [{ command: 'vercel ai-gateway routers auto list' }],
    });
  });

  it('stops an agent without --confirm-name, with the command to run', async () => {
    client.isAgent = true;
    client.nonInteractive = true;

    expect(await run('delete', 'support')).toBe(2);
    expect(deleted).toEqual([]);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      reason: 'confirmation_required',
      userActionRequired: true,
      data: { noun: 'auto router', target: 'support', effects },
      next: [
        {
          command:
            'vercel ai-gateway routers auto delete support --confirm-name support',
        },
      ],
    });
  });

  it('refuses vercel/auto and a missing auto router', async () => {
    expect(await run('delete', 'vercel/auto')).toBe(2);
    expect(stderr()).toContain("Can't delete vercel/auto. Vercel manages it.");

    expect(await run('delete', 'gone', '--confirm-name', 'gone')).toBe(1);
    expect(stderr()).toContain(
      "Couldn't find auto router router/gone in acme."
    );
    expect(deleted).toEqual([]);
  });

  it('deletes nothing when --confirm-name names a different auto router', async () => {
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(
      await run('delete', 'support', '--confirm-name', 'billing', '--json')
    ).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('invalid_arguments');
  });

  it('never prompts with --json on a TTY, and asks for approval', async () => {
    client.stdin.isTTY = true;
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await run('delete', 'support', '--json')).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
    expect(client.stdout.getFullOutput()).toBe('');
    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure).toMatchObject({
      reason: 'confirmation_required',
      data: { effects },
    });
  });

  it('never prompts with --non-interactive, and asks for approval', async () => {
    client.nonInteractive = true;
    const confirm = vi.spyOn(client.input, 'confirm');

    expect(await run('delete', 'support', '--non-interactive')).toBe(2);

    expect(confirm).not.toHaveBeenCalled();
    expect(deleted).toEqual([]);
  });

  it('reports a failed read as a read, with nothing sent', async () => {
    readStatus = 500;

    expect(await run('delete', 'support', '--confirm-name', 'support')).toBe(1);

    expect(deleted).toEqual([]);
    expect(stderr()).toContain(
      "Failed to read router/support, so it wasn't deleted."
    );
    expect(stderr()).not.toContain("Can't confirm");
  });

  it("can't confirm the outcome when the delete fails on the server", async () => {
    deleteStatus = 500;

    expect(
      await run('delete', 'support', '--confirm-name', 'support', '--json')
    ).toBe(1);

    const failure = JSON.parse(stderr().trim().split('\n').pop()!);
    expect(failure.reason).toBe('unknown_outcome');
  });

  it('names who can delete it when the API refuses', async () => {
    deleteStatus = 403;

    expect(await run('delete', 'support', '--confirm-name', 'support')).toBe(1);
    expect(stderr()).toContain(
      'Only the creator of router/support or a team owner can delete it.'
    );
  });
});
