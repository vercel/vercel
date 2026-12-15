import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import kms from '../../../../src/commands/kms';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import {
  createProjectGrant,
  useDeleteProjectGrant,
  useIssuer,
  useIssuerNotFound,
  useKmsError,
} from '../../../mocks/kms';

function useGrantedIssuer(issuerId: string, projectId: string) {
  return useIssuer(issuerId, {
    name: 'my-issuer',
    policies: [
      createProjectGrant({
        projectId,
        environments: ['production', 'preview'],
      }),
    ],
  });
}

describe('kms rm-grant', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('kms', 'rm-grant', '--help');
      const exitCodePromise = kms(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'flag:help', value: 'kms:rm-grant' },
      ]);
    });
  });

  it('removes a grant after confirmation', async () => {
    useUser();
    useGrantedIssuer('iss_test', 'prj_1');
    useDeleteProjectGrant('iss_test', 'prj_1');
    client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1');
    const exitCodePromise = kms(client);
    await expect(client.stderr).toOutput('Remove grant for project prj_1?');
    client.stdin.write('y\n');
    await expect(exitCodePromise).resolves.toEqual(0);
    await expect(client.stderr).toOutput('Removed');
  });

  it('skips the prompt with --yes and tracks the flag', async () => {
    useUser();
    useGrantedIssuer('iss_test', 'prj_1');
    useDeleteProjectGrant('iss_test', 'prj_1');
    client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1', '--yes');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:remove-grant', value: 'rm-grant' },
      { key: 'argument:issuerId', value: '[REDACTED]' },
      { key: 'argument:projectId', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it('reports a project that has no grant on the issuer', async () => {
    useUser();
    useIssuer('iss_test', { policies: [] });
    client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_missing');
    const exitCode = await kms(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput(
      'No grant for project prj_missing on issuer iss_test.'
    );
  });

  it('explains a 403 as a permissions problem', async () => {
    useUser();
    useGrantedIssuer('iss_test', 'prj_1');
    useKmsError(
      {
        method: 'delete',
        path: '/v1/kms/issuers/iss_test/policies/project-grant/prj_1',
      },
      403,
      'forbidden',
      'Not authorized'
    );
    client.setArgv(
      'kms',
      'rm-grant',
      'iss_test',
      'prj_1',
      '--confirm-name',
      'prj_1'
    );
    const exitCode = await kms(client);
    expect(exitCode).toEqual(1);
    await expect(client.stderr).toOutput('requires the Owner role');
  });

  describe('non-interactive', () => {
    it('emits a success payload with --confirm-name', async () => {
      useUser();
      useGrantedIssuer('iss_test', 'prj_1');
      useDeleteProjectGrant('iss_test', 'prj_1');
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'rm-grant',
        'iss_test',
        'prj_1',
        '--confirm-name',
        'prj_1'
      );
      const exitCode = await kms(client);
      expect(exitCode).toEqual(0);

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'ok',
        grant: { issuerId: 'iss_test', projectId: 'prj_1' },
      });
    });

    it('reports a missing grant as JSON', async () => {
      useUser();
      useIssuer('iss_test', { policies: [] });
      client.nonInteractive = true;
      client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_missing');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(kms(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'not_found',
        message: 'No grant for project prj_missing on issuer iss_test.',
      });
    });
  });

  describe('approval', () => {
    let removed: string[];

    beforeEach(() => {
      removed = [];
      useUser();
      useGrantedIssuer('iss_test', 'prj_1');
      client.scenario.delete(
        '/v1/kms/issuers/iss_test/policies/project-grant/prj_1',
        (_req, res) => {
          removed.push('prj_1');
          res.status(204).end();
        }
      );
    });

    const effects = [
      'Removes the grant for project prj_1 on issuer my-issuer, in production, preview.',
      'The project can no longer sign new tokens with this issuer.',
    ];

    it('shows a person the grant, and exits 0 when they answer no', async () => {
      client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput('Remove grant for project prj_1?');
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      client.stdin.write('n\n');

      expect(await exitCode).toEqual(0);
      expect(removed).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'rm-grant',
        'iss_test',
        'prj_1',
        '--non-interactive'
      );

      expect(await kms(client)).toEqual(1);
      expect(removed).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel kms rm-grant iss_test prj_1 --non-interactive --confirm-name prj_1',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1', '--yes');

      expect(await kms(client)).toEqual(0);
      expect(removed).toEqual(['prj_1']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name prj_1.'
      );
    });

    it.each([
      ['y', ['prj_1']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1');
      const exitCode = kms(client);

      await expect(client.stderr).toOutput(
        'Remove grant for project prj_1? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toEqual(0);
      expect(removed).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'rm-grant', 'iss_test', 'prj_1', ...flags);

      expect(await kms(client)).toEqual(2);
      expect(removed).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'remove',
          noun: 'grant for project',
          target: 'prj_1',
          effects,
        },
        next: [
          {
            command: 'vercel kms rm-grant iss_test prj_1 --confirm-name prj_1',
          },
        ],
      });
    });

    it('removes the grant for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'kms',
        'rm-grant',
        'iss_test',
        'prj_1',
        '--confirm-name',
        'prj_1'
      );

      expect(await kms(client)).toEqual(0);
      expect(removed).toEqual(['prj_1']);
    });

    it('removes nothing when --confirm-name names another project', async () => {
      client.setArgv(
        'kms',
        'rm-grant',
        'iss_test',
        'prj_1',
        '--confirm-name',
        'prj_other'
      );

      expect(await kms(client)).toEqual(2);
      expect(removed).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "prj_other", not the grant for project ID "prj_1". Nothing was changed.'
      );
    });

    it('checks the issuer exists before asking for approval', async () => {
      useIssuerNotFound('iss_missing');
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('kms', 'rm-grant', 'iss_missing', 'prj_1');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(kms(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.reason).not.toBe('confirmation_required');
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'kms',
        'rm-grant',
        'iss_test',
        'prj_1',
        '--confirm-name',
        'prj_1'
      );

      expect(await kms(client)).toEqual(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:remove-grant', value: 'rm-grant' },
        { key: 'argument:issuerId', value: '[REDACTED]' },
        { key: 'argument:projectId', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
