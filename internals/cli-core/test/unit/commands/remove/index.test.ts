import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  defaultProject,
  useProject,
  useUnknownProject,
} from '../../../mocks/project';
import remove from '../../../../src/commands/remove';
import { useDeployment } from '../../../mocks/deployment';
import { useUser } from '../../../mocks/user';
import sleep from '../../../../src/util/sleep';
import { MAX_ATTEMPTS } from '../../../../src/commands/remove/remove-deployment';

vi.mock('../../../../src/util/sleep', () => ({ default: vi.fn() }));

function setupDeployments(count: number) {
  const user = useUser();
  const project = useProject({ ...defaultProject, id: '123' });
  useUnknownProject();
  const deployments = Array.from({ length: count }, () =>
    useDeployment({ creator: user, project })
  );
  // Remove jitter from waits. Set after the mocks above, which use
  // `Math.random` to create distinct deployments.
  vi.spyOn(Math, 'random').mockReturnValue(0);
  return deployments;
}

function useDeleteEndpoint(
  handler: (id: string, attempt: number, res: any) => void
) {
  const attempts = new Map<string, number>();
  client.scenario.delete('/now/deployments/:id', (req, res) => {
    const attempt = (attempts.get(req.params.id) ?? 0) + 1;
    attempts.set(req.params.id, attempt);
    handler(req.params.id, attempt, res);
  });
  return attempts;
}

function rateLimited(res: any) {
  res.set('Retry-After', '600');
  res.status(429).json({
    error: { code: 'rate_limited', message: 'Too many requests' },
  });
}

function sleptFor(minMs: number, maxMs: number) {
  return vi.mocked(sleep).mock.calls.some((call: unknown[]) => {
    const waitMs = Number(call[0]);
    return waitMs >= minMs && waitMs <= maxMs;
  });
}

const RATE_LIMIT_WARNING =
  'Vercel API rate limit reached. Continuing automatically in 10 minutes…';

describe('remove', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.mocked(sleep).mockClear();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'remove';

      client.setArgv(command, '--help');
      const exitCodePromise = remove(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: command,
        },
      ]);
    });
  });

  describe('fails', () => {
    it('should error if missing deployment url', async () => {
      client.setArgv('remove');
      const exitCodePromise = remove(client);

      await expect(client.stderr).toOutput(
        'Error: `vercel rm` expects at least one argument'
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "remove"').toEqual(2);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'NONE' },
      ]);
    });

    it('should error without calling API for invalid names', async () => {
      const badDeployName = '/#';
      client.setArgv('remove', badDeployName);
      const exitCodePromise = remove(client);

      await expect(client.stderr).toOutput(
        `Error: The provided argument "${badDeployName}" is not a valid deployment or project`
      );
      const exitCode = await exitCodePromise;
      expect(exitCode, 'exit code for "remove"').toEqual(2);
    });
  });

  describe('succeeds', () => {
    it('when using --hard', async () => {
      const user = useUser();

      const project = useProject({
        ...defaultProject,
        id: '123',
      });

      useUnknownProject();

      const deployment = useDeployment({
        creator: user,
        project,
      });

      client.scenario.delete('/now/deployments/:id', (req, res) => {
        res.json({});
      });

      client.setArgv('remove', deployment.url, '--hard', '--yes');
      await remove(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'ONE' },
        { key: 'flag:hard', value: 'TRUE' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it('when using --safe', async () => {
      const user = useUser();

      const project = useProject({
        ...defaultProject,
        id: '123',
      });

      useUnknownProject();

      const deployment = useDeployment({
        creator: user,
        project,
      });

      client.scenario.delete('/now/deployments/:id', (req, res) => {
        res.json({});
      });

      client.scenario.get('/v6/deployments', (req, res) => {
        res.json({});
      });

      client.setArgv('remove', deployment.url, '--safe', '--yes');
      await remove(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'ONE' },
        { key: 'flag:safe', value: 'TRUE' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });

    it('when using --yes', async () => {
      const user = useUser();

      const project = useProject({
        ...defaultProject,
        id: '123',
      });

      useUnknownProject();

      const deployment = useDeployment({
        creator: user,
        project,
      });

      client.scenario.delete('/now/deployments/:id', (req, res) => {
        res.json({});
      });

      client.setArgv('remove', deployment.url, '--yes');
      await remove(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'ONE' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'destructive:yes' },
      ]);
    });
  });

  describe('bulk removal', () => {
    it('pauses every removal once on a 429, then removes them all', async () => {
      const deployments = setupDeployments(3);
      const attempts = useDeleteEndpoint((_id, attempt, res) => {
        if (attempt === 1) {
          rateLimited(res);
          return;
        }
        res.json({});
      });

      client.setArgv('remove', ...deployments.map(d => d.url), '--yes');
      expect(await remove(client)).toEqual(0);

      expect([...attempts.values()]).toEqual([2, 2, 2]);
      expect(sleptFor(590_000, 600_000)).toBe(true);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Removing 3 deployments… 0 of 3 done');
      // Parallel removals share one pause, so it is announced once.
      expect(stderr.split(RATE_LIMIT_WARNING)).toHaveLength(2);
      expect(stderr).toContain(
        'To delete old deployments automatically, set a deployment retention policy: https://vercel.com/docs/deployment-retention'
      );
      expect(stderr).toContain('Removed 3 deployments');
      expect(stderr).not.toContain('Only 200 deployments can get deleted');
    });

    it('waits for the limit to reset instead of sending requests that would 429', async () => {
      const deployments = setupDeployments(12);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => {
        res.set('X-RateLimit-Limit', '200');
        res.set('X-RateLimit-Remaining', '0');
        res.set(
          'X-RateLimit-Reset',
          String(Math.ceil(Date.now() / 1000) + 600)
        );
        res.json({});
      });

      client.setArgv('remove', ...deployments.map(d => d.url), '--yes');
      expect(await remove(client)).toEqual(0);

      // Ten run at once; the other two wait for the reset.
      expect([...attempts.values()].every(count => count === 1)).toBe(true);
      expect(attempts.size).toEqual(12);
      expect(sleptFor(595_000, 601_000)).toBe(true);
      const stderr = client.stderr.getFullOutput();
      expect(stderr.split(RATE_LIMIT_WARNING)).toHaveLength(2);
      expect(stderr).toContain('Removed 12 deployments');
    });

    it('retries a request that times out', async () => {
      const [deployment] = setupDeployments(1);
      const timeout = AbortSignal.timeout.bind(AbortSignal);
      vi.spyOn(AbortSignal, 'timeout').mockImplementation(() => timeout(50));
      const attempts = useDeleteEndpoint((_id, attempt, res) => {
        if (attempt === 1) {
          // Never answers in time.
          setTimeout(() => res.json({}), 500);
          return;
        }
        res.json({});
      });

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(0);

      expect([...attempts.values()]).toEqual([2]);
      expect(client.stderr.getFullOutput()).toContain('Removed 1 deployment');
    });

    it('treats a 404 after a server error as removed', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, attempt, res) => {
        if (attempt === 1) {
          res.status(500).json({ error: { code: 'internal_server_error' } });
          return;
        }
        res.status(404).json({ error: { code: 'not_found' } });
      });

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(0);

      expect([...attempts.values()]).toEqual([2]);
      expect(client.stderr.getFullOutput()).toContain('Removed 1 deployment');
    });

    it('waits as long as a 503 asks before retrying', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, attempt, res) => {
        if (attempt === 1) {
          res.set('Retry-After', '120');
          res.status(503).json({ error: { code: 'service_unavailable' } });
          return;
        }
        res.json({});
      });

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(0);

      expect([...attempts.values()]).toEqual([2]);
      expect(sleptFor(120_000, 120_000)).toBe(true);
      expect(client.stderr.getFullOutput()).toContain('Removed 1 deployment');
    });

    it('fails instead of waiting when a 503 asks for too long', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => {
        res.set('Retry-After', '3600');
        res.status(503).json({
          error: { code: 'service_unavailable', message: 'Unavailable' },
        });
      });

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(1);

      expect([...attempts.values()]).toEqual([1]);
      expect(sleep).not.toHaveBeenCalled();
      expect(client.stderr.getFullOutput()).toContain(
        'Failed to remove 1 of 1'
      );
    });

    it('stops retrying after repeated server errors', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => {
        res.status(500).json({
          error: { code: 'internal_server_error', message: 'Boom' },
        });
      });

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(1);

      expect([...attempts.values()]).toEqual([MAX_ATTEMPTS]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Failed to remove 1 of 1');
      expect(stderr).toContain(deployment.url);
      expect(stderr).not.toContain('Success!');
    });

    it('removes the rest when one removal fails', async () => {
      const [forbidden, allowed] = setupDeployments(2);
      const attempts = useDeleteEndpoint((id, _attempt, res) => {
        if (id === forbidden.id) {
          res.status(403).json({
            error: { code: 'forbidden', message: 'Not allowed' },
          });
          return;
        }
        res.json({});
      });

      client.setArgv('remove', forbidden.url, allowed.url, '--yes');
      expect(await remove(client)).toEqual(1);

      expect(attempts.get(forbidden.id)).toEqual(1);
      expect(attempts.get(allowed.id)).toEqual(1);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Removed 1 deployment');
      expect(stderr).toContain('Failed to remove 1 of 2');
      expect(stderr).toContain(`${forbidden.url}: Not allowed`);
    });

    it('does not mention rate limits when none are hit', async () => {
      const [deployment] = setupDeployments(1);
      useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.setArgv('remove', deployment.url, '--yes');
      expect(await remove(client)).toEqual(0);

      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Removing 1 deployment… 0 of 1 done');
      expect(stderr).not.toContain('rate limit');
      expect(stderr).not.toContain('retention policy');
      expect(sleep).not.toHaveBeenCalled();
    });

    it('cancels instead of waiting when stdin closes without an answer', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.stdin.isTTY = false;
      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment? (y/N)');
      client.stdin.end();

      expect(await exitCode).toEqual(1);
      expect(attempts.size).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        'No answer. Nothing was changed.'
      );
    });
  });

  describe('approval', () => {
    it('shows a person what it deletes and asks y/N', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment?');
      expect(client.stderr.getFullOutput()).toContain(
        `Deletes deployment ${deployment.id} (https://${deployment.url}).`
      );
      client.stdin.write('y\n');

      expect(await exitCode).toEqual(0);
      expect(attempts.size).toEqual(1);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'ONE' },
        { key: 'approval', value: 'destructive:prompt' },
      ]);
    });

    it('deletes nothing and exits 1 when a person answers no', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment?');
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(1);
      expect(attempts.size).toEqual(0);
    });

    it.each([
      ['y', 0, 1],
      ['yes', 0, 1],
      ['n', 1, 0],
    ])('keeps reading a piped %s (exit %i)', async (answer, code, deleted) => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.stdin.isTTY = false;
      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(code);
      expect(attempts.size).toEqual(deleted);
      expect(client.stderr.getFullOutput()).toContain(
        'Without a terminal, this will need --confirm-name in a future major version.'
      );
    });

    it.each([
      [['ye', 's\n'], 0, 1],
      [['y', 'ikes\n'], 1, 0],
    ])('waits for the whole line of a piped answer sent as %j', async (chunks, code, deleted) => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.stdin.isTTY = false;
      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment? (y/N)');
      for (const chunk of chunks) {
        client.stdin.write(chunk);
        await new Promise(resolve => setImmediate(resolve));
      }

      expect(await exitCode).toEqual(code);
      expect(attempts.size).toEqual(deleted);
    });

    it('takes a piped answer that ends without a newline', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.stdin.isTTY = false;
      client.setArgv('remove', deployment.url);
      const exitCode = remove(client);
      await expect(client.stderr).toOutput('Delete 1 deployment? (y/N)');
      client.stdin.write('y');
      client.stdin.end();

      expect(await exitCode).toEqual(0);
      expect(attempts.size).toEqual(1);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      const [first, second] = setupDeployments(2);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.stdin.isTTY = false;
      client.setArgv('remove', first.url, second.url, '--yes');

      expect(await remove(client)).toEqual(0);
      expect(attempts.size).toEqual(2);
      expect(client.stderr.getFullOutput()).toContain(
        `--yes is deprecated for this command. Use --confirm-name ${first.url} --confirm-name ${second.url}.`
      );
    });

    it('deletes with --confirm-name given once for each target', async () => {
      const [first, second] = setupDeployments(2);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'remove',
        first.url,
        second.url,
        '--confirm-name',
        first.url,
        '--confirm-name',
        second.url
      );

      expect(await remove(client)).toEqual(0);
      expect(attempts.size).toEqual(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'argument:nameOrDeploymentId', value: 'MANY' },
        { key: 'option:confirm-name', value: 'MANY' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    // The undo step `deploy` suggests after a first deployment that went to
    // Production: one Deployment ID and no approval, with the global options
    // of the deploy.
    it.each([
      [[]],
      [['--non-interactive']],
    ])('stops an agent that runs the undo step deploy suggests, with %j', async flags => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('remove', deployment.id, ...flags);

      expect(await remove(client)).toEqual(2);
      expect(attempts.size).toEqual(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          targets: [deployment.id],
          effects: [
            `Deletes deployment ${deployment.id} (https://${deployment.url}).`,
          ],
        },
      });
      // Its own next step is the one that carries the approval.
      expect(payload.next).toHaveLength(1);
      expect(payload.next[0].command).toContain(
        `--confirm-name ${deployment.id}`
      );
      expect(payload.next[0].when).toMatch(/^Only after a human approves: /);
    });

    it('deletes nothing when a target is not named', async () => {
      const [first, second] = setupDeployments(2);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.setArgv(
        'remove',
        first.url,
        second.url,
        '--confirm-name',
        first.url
      );

      expect(await remove(client)).toEqual(2);
      expect(attempts.size).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        `Can't delete 2 deployments. --confirm-name is missing for "${second.url}". Nothing was changed.`
      );
    });

    it('deletes nothing when --confirm-name names something else', async () => {
      const [deployment] = setupDeployments(1);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.setArgv(
        'remove',
        deployment.url,
        '--confirm-name',
        deployment.url,
        '--confirm-name',
        'other.vercel.app'
      );

      expect(await remove(client)).toEqual(2);
      expect(attempts.size).toEqual(0);
      expect(client.stderr.getFullOutput()).toContain(
        `--confirm-name "other.vercel.app" isn't one of them`
      );
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      const [first, second] = setupDeployments(2);
      const attempts = useDeleteEndpoint((_id, _attempt, res) => res.json({}));

      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('remove', first.url, second.url, ...flags);

      expect(await remove(client)).toEqual(2);
      expect(attempts.size).toEqual(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: '2 deployments',
          targets: [first.url, second.url],
          effects: [
            `Deletes deployment ${first.id} (https://${first.url}).`,
            `Deletes deployment ${second.id} (https://${second.url}).`,
          ],
        },
        next: [
          {
            command: `vercel remove ${first.url} ${second.url} --confirm-name ${first.url} --confirm-name ${second.url}`,
          },
        ],
      });
    });
  });
});
