import { describe, beforeEach, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import connect from '../../../../src/commands/connex';
import { effectsDigest } from '../../../../src/util/approval';

const CONNECTOR_ID = 'scl_abc123';
const CONNECTOR_UID = 'slack/my-bot';
const CONNECTOR_NAME = 'My Bot';

const DEFAULT_REVOKE_RESULT = {
  tokensFound: 2,
  deleted: 2,
  providerRevoked: 2,
  providerSkipped: 0,
  providerFailed: 0,
};

describe('connex revoke-tokens', () => {
  beforeEach(() => {
    client.reset();
    useUser();
    const team = useTeam('team_test');
    client.config.currentTeam = team.id;
  });

  it('errors when no connector argument is provided', async () => {
    client.setArgv('connect', 'revoke-tokens');

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Missing connector ID or UID'
    );
  });

  it('errors when both --my-tokens and --all-tokens are provided', async () => {
    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--all-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      '--my-tokens and --all-tokens are mutually exclusive'
    );
  });

  it('errors when --yes is passed without a scope flag', async () => {
    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--yes');

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      '--yes requires a scope option'
    );
    expect(client.stderr.getFullOutput()).toContain('--my-tokens');
    expect(client.stderr.getFullOutput()).toContain('--all-tokens');
  });

  describe('--json without --yes, as before 68.7.0', () => {
    let requests: string[];

    beforeEach(() => {
      requests = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (req, res) => {
        requests.push(req.path);
        res.json({
          id: CONNECTOR_ID,
          uid: CONNECTOR_UID,
          name: CONNECTOR_NAME,
        });
      });
    });

    it.each([
      [['--my-tokens', '--format=json']],
      [['--all-tokens', '--json']],
      [['--json']],
    ])('fails with exit 2 before any request for %j', async flags => {
      client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, ...flags);

      expect(await connect(client)).toBe(2);
      expect(requests).toEqual([]);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        '--json requires --yes to skip confirmation prompts'
      );
    });

    it('still stops an agent at the approval', async () => {
      client.isAgent = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--json'
      );

      expect(await connect(client)).toBe(2);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'confirmation_required',
      });
    });
  });

  it('errors with a friendly message when the connector is not found', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.statusCode = 404;
      res.json({ error: { code: 'not_found', message: 'Not Found' } });
    });

    client.setArgv(
      'connect',
      'revoke-tokens',
      'scl_missing',
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('No connector found for');
  });

  it('errors in non-TTY when no scope flag is provided', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });

    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID);
    (client.stdin as unknown as { isTTY: boolean }).isTTY = false;

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain('Scope required');
    expect(client.stderr.getFullOutput()).toContain('--my-tokens');
    expect(client.stderr.getFullOutput()).toContain('--all-tokens');
  });

  it('needs approval when stdin is not a TTY, with exit 1 as before', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });

    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--my-tokens');
    (client.stdin as unknown as { isTTY: boolean }).isTTY = false;

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Can't revoke tokens for connector scl_abc123 without approval."
    );
    expect(stderr).toContain(
      'vercel connect revoke-tokens scl_abc123 --my-tokens --confirm-name scl_abc123'
    );
  });

  it('strips ansi from the connector name in output', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({
        id: CONNECTOR_ID,
        uid: CONNECTOR_UID,
        name: 'Evil\x1b[2J Bot',
      });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Evil Bot');
    expect(stderr).not.toContain('\x1b[2J');
  });

  it('revokes my tokens with --my-tokens --yes and sends the correct body', async () => {
    let requestBody: unknown;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (req, res) => {
        requestBody = req.body;
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_UID,
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Revoked your');
    expect(client.stderr.getFullOutput()).toContain(CONNECTOR_NAME);
    const body = requestBody as { subject?: { type: string; id: string } };
    expect(body.subject?.type).toBe('user');
    expect(body.subject?.id).toBeTruthy();
  });

  it('revokes all tokens with --all-tokens --yes and sends an empty body', async () => {
    let requestBody: unknown;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (req, res) => {
        requestBody = req.body;
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--all-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('Revoked all');
    expect(client.stderr.getFullOutput()).toContain(CONNECTOR_NAME);
    expect(requestBody).toEqual({});
  });

  it('shows confirmation prompt and proceeds on confirm (--my-tokens)', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        deleteCalled = true;
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--my-tokens');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Revoke tokens for connector scl_abc123?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Revokes the tokens issued from My Bot for your account.'
    );
    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(true);
  });

  it('cancels cleanly when the user declines the prompt', async () => {
    let deleteCalled = false;

    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        deleteCalled = true;
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--my-tokens');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Revoke tokens for connector scl_abc123?'
    );
    client.stdin.write('n\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
    expect(deleteCalled).toBe(false);
    expect(client.stderr.getFullOutput()).toContain('Canceled');
  });

  it('emits a JSON receipt on --confirm-name --format=json', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({
        id: CONNECTOR_ID,
        uid: CONNECTOR_UID,
        name: CONNECTOR_NAME,
        supportsRevocation: true,
      });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--confirm-name',
      CONNECTOR_ID,
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(client.stdout.getFullOutput().trim());
    expect(parsed.warnings).toBeUndefined();
    expect(parsed).toMatchObject({
      id: CONNECTOR_ID,
      uid: CONNECTOR_UID,
      scope: 'mine',
      supportsRevocation: true,
      tokensFound: 2,
      deleted: 2,
      providerRevoked: 2,
      providerSkipped: 0,
      providerFailed: 0,
    });
  });

  it('emits scope:all in JSON receipt for --all-tokens', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--all-tokens',
      '--yes',
      '--format=json'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    const parsed = JSON.parse(client.stdout.getFullOutput().trim());
    expect(parsed.scope).toBe('all');
  });

  it('surfaces a friendly error on 403 from the DELETE endpoint', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.statusCode = 403;
        res.json({ error: { code: 'forbidden', message: 'Forbidden' } });
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "don't have permission to revoke tokens"
    );
  });

  it('warns when providerFailed is non-zero', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({ id: CONNECTOR_ID, uid: CONNECTOR_UID, name: CONNECTOR_NAME });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json({ ...DEFAULT_REVOKE_RESULT, providerFailed: 1 });
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'could not be revoked from the provider'
    );
  });

  it('warns before confirmation when connector does not support provider revocation', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({
        id: CONNECTOR_ID,
        uid: CONNECTOR_UID,
        name: CONNECTOR_NAME,
        supportsRevocation: false,
      });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--my-tokens');

    const exitCodePromise = connect(client);

    await expect(client.stderr).toOutput(
      'Revoke tokens for connector scl_abc123?'
    );
    expect(client.stderr.getFullOutput()).toContain(
      "My Bot doesn't support revoking tokens at the provider, so they may stay valid there until they expire."
    );
    client.stdin.write('y\n');

    const exitCode = await exitCodePromise;

    expect(exitCode).toBe(0);
  });

  it('warns after success when connector does not support provider revocation', async () => {
    client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
      res.json({
        id: CONNECTOR_ID,
        uid: CONNECTOR_UID,
        name: CONNECTOR_NAME,
        supportsRevocation: false,
      });
    });
    client.scenario.delete(
      '/v1/connect/connectors/:clientId/tokens',
      (_req, res) => {
        res.json(DEFAULT_REVOKE_RESULT);
      }
    );

    client.setArgv(
      'connect',
      'revoke-tokens',
      CONNECTOR_ID,
      '--my-tokens',
      '--yes'
    );

    const exitCode = await connect(client);

    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'does not support provider-side token revocation'
    );
    expect(client.stderr.getFullOutput()).toContain(
      'may remain valid at the provider'
    );
  });

  describe('approval', () => {
    let revoked: unknown[];
    const digest = effectsDigest({
      connectorId: CONNECTOR_ID,
      scope: 'all',
      supportsRevocation: true,
    });

    function useConnector(
      uid = CONNECTOR_UID,
      { supportsRevocation }: { supportsRevocation?: boolean } = {}
    ) {
      revoked = [];
      client.scenario.get('/v1/connect/connectors/:clientId', (_req, res) => {
        res.json({
          id: CONNECTOR_ID,
          uid,
          name: CONNECTOR_NAME,
          supportsRevocation,
        });
      });
      client.scenario.delete(
        '/v1/connect/connectors/:clientId/tokens',
        (req, res) => {
          revoked.push(req.body);
          res.json(DEFAULT_REVOKE_RESULT);
        }
      );
    }

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--all-tokens',
        ...flags
      );

      expect(await connect(client)).toBe(2);
      expect(revoked).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'revoke',
          noun: 'tokens for connector',
          target: CONNECTOR_ID,
          effects: [
            'Revokes every token issued from My Bot, for all users and installations. Anyone using it will need to re-authorize.',
            'This cannot be undone.',
          ],
          effectsDigest: digest,
        },
        next: [
          {
            command: `vercel connect revoke-tokens scl_abc123 --all-tokens --confirm-name scl_abc123 --effects-digest ${digest}`,
          },
        ],
      });
    });

    it('names a connector chosen by UID by its ID in the suggested command', async () => {
      const uid = 'x & calc.exe';
      useConnector(uid);
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('connect', 'revoke-tokens', uid, '--my-tokens');

      expect(await connect(client)).toBe(2);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.next[0].command).toBe(
        'vercel connect revoke-tokens scl_abc123 --my-tokens --confirm-name scl_abc123'
      );
      expect(payload.next[0].command).not.toContain('calc.exe');
    });

    it('revokes all tokens for an agent with --confirm-name and the digest', async () => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_UID,
        '--all-tokens',
        '--confirm-name',
        CONNECTOR_ID,
        '--effects-digest',
        digest
      );

      expect(await connect(client)).toBe(0);
      expect(revoked).toEqual([{}]);
    });

    it('stops an agent approving all tokens without the digest', async () => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--all-tokens',
        '--confirm-name',
        CONNECTOR_ID
      );

      expect(await connect(client)).toBe(2);
      expect(revoked).toEqual([]);
      expect(
        JSON.parse(client.stdout.getFullOutput()).next[0].command
      ).toContain(`--effects-digest ${digest}`);
    });

    it('revokes nothing when the preview changed since the digest', async () => {
      // The preview said tokens are revoked at the provider; now they aren't.
      useConnector(CONNECTOR_UID, { supportsRevocation: false });
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--all-tokens',
        '--confirm-name',
        CONNECTOR_ID,
        '--effects-digest',
        digest
      );

      expect(await connect(client)).toBe(1);
      expect(revoked).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'effects_changed',
      });
    });

    it('needs no digest for your own tokens', async () => {
      useConnector();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--confirm-name',
        CONNECTOR_ID
      );

      expect(await connect(client)).toBe(0);
      expect(revoked).toHaveLength(1);
    });

    it('asks a person in a terminal without a digest', async () => {
      useConnector();
      client.setArgv('connect', 'revoke-tokens', CONNECTOR_ID, '--all-tokens');
      const exitCode = connect(client);

      await expect(client.stderr).toOutput('Revoke tokens for connector');
      client.stdin.write('y\n');
      expect(await exitCode).toBe(0);
      expect(revoked).toEqual([{}]);
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      useConnector();
      client.stdin.isTTY = false;
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--yes',
        '--format=json'
      );

      expect(await connect(client)).toBe(0);
      expect(revoked).toHaveLength(1);
      expect(JSON.parse(client.stdout.getFullOutput()).warnings).toEqual([
        {
          reason: 'deprecated',
          message:
            '--yes is deprecated for this command. Use --confirm-name scl_abc123.',
        },
      ]);
    });

    it('revokes nothing when --confirm-name names another connector', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--confirm-name',
        'scl_other'
      );

      expect(await connect(client)).toBe(2);
      expect(revoked).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "scl_other", not the tokens for connector ID "scl_abc123". Nothing was changed.'
      );
    });

    it('revokes nothing with --json and an empty --confirm-name', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--json',
        '--confirm-name',
        ''
      );

      expect(await connect(client)).toBe(2);
      expect(revoked).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'invalid_arguments',
        message: expect.stringContaining(
          '--confirm-name is "", not the tokens for connector ID "scl_abc123".'
        ),
      });
      expect(client.stderr.getFullOutput()).not.toContain(
        '--json requires --yes'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      useConnector();
      client.setArgv(
        'connect',
        'revoke-tokens',
        CONNECTOR_ID,
        '--my-tokens',
        '--confirm-name',
        CONNECTOR_ID
      );

      expect(await connect(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:revoke-tokens', value: 'revoke-tokens' },
        { key: 'argument:id', value: '[REDACTED]' },
        { key: 'flag:my-tokens', value: 'TRUE' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
