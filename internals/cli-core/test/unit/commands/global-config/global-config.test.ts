import { createHash } from 'node:crypto';
import chalk from 'chalk';
import stripAnsi from 'strip-ansi';
import { describe, expect, it, beforeEach, vi, afterEach } from 'vitest';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import { defaultProject, useProject } from '../../../mocks/project';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import globalConfig from '../../../../src/commands/global-config';
import { teamCache } from '../../../../src/util/teams/get-team-by-id-or-slug';
import { effectsDigest } from '../../../../src/util/approval';

describe('global-config', () => {
  beforeEach(() => {
    teamCache.clear();
    client.reset();
    client.config.currentTeam = 'team_ec_test';
    useUser();
    client.scenario.get('/teams/team_ec_test', (_req, res) => {
      res.json({
        id: 'team_ec_test',
        slug: 'ec-team',
        name: 'EC Team',
        billing: { plan: 'pro', period: { start: 0, end: 0 }, addons: [] },
      });
    });
  });

  it('lists edge configs in table output', async () => {
    client.scenario.get('/v1/global-config', (req, res) => {
      expect(req.query.teamId).toBe('team_ec_test');
      res.json([
        {
          id: 'ecfg_list1',
          slug: 'flags',
          itemCount: 2,
          sizeInBytes: 120,
          updatedAt: 1_700_000_000_000,
        },
      ]);
    });

    client.setArgv('global-config', 'list');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('ecfg_list1');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:list',
        value: 'list',
      },
    ]);
  });

  it('resolves slug when getting a config', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_resolve', slug: 'my-store' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_resolve', (req, res) => {
      expect(req.query.teamId).toBe('team_ec_test');
      res.json({
        id: 'ecfg_resolve',
        slug: 'my-store',
        itemCount: 0,
        digest: 'd',
      });
    });

    client.setArgv('global-config', 'get', 'my-store', '--format', 'json');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out.id).toBe('ecfg_resolve');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:inspect',
        value: 'get',
      },
      {
        key: 'argument:id-or-slug',
        value: 'my-store',
      },
      {
        key: 'option:format',
        value: 'json',
      },
    ]);
    // JSON output keeps stderr clean, so no deprecation warning here.
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
  });

  it('warns when getting a config by the deprecated get name', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_resolve', slug: 'my-store' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_resolve', (_req, res) => {
      res.json({
        id: 'ecfg_resolve',
        slug: 'my-store',
        itemCount: 0,
        digest: 'd',
      });
    });

    client.setArgv('global-config', 'get', 'my-store');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      '`vercel global-config get` is deprecated. Use `vercel global-config inspect`.'
    );
  });

  it('inspects a config without a deprecation warning', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_resolve', slug: 'my-store' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_resolve', (_req, res) => {
      res.json({
        id: 'ecfg_resolve',
        slug: 'my-store',
        itemCount: 0,
        digest: 'd',
      });
    });

    client.setArgv('global-config', 'inspect', 'my-store', '--format', 'json');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out.id).toBe('ecfg_resolve');
    expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:inspect',
        value: 'inspect',
      },
      {
        key: 'argument:id-or-slug',
        value: 'my-store',
      },
      {
        key: 'option:format',
        value: 'json',
      },
    ]);
  });

  it('creates a token with --add', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_tok', slug: 's' }]);
    });
    client.scenario.post('/v1/global-config/ecfg_tok/token', (req, res) => {
      expect(req.body).toEqual({ label: 'ci' });
      res.status(201).json({ token: 'tok_secret', id: 'tokid_1' });
    });

    client.setArgv('global-config', 'tokens', 'ecfg_tok', '--add', 'ci');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    await expect(client.stderr).toOutput('tok_secret');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:tokens',
        value: 'tokens',
      },
      {
        key: 'argument:id-or-slug',
        value: 'ecfg_tok',
      },
      {
        key: 'option:add',
        value: '[REDACTED]',
      },
      { key: 'output:global-config-token-id', value: 'tokid_1' },
    ]);
  });

  it('revokes by id when --remove values match known token ids', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_rm_id', slug: 's' }]);
    });
    let listCount = 0;
    client.scenario.get('/v1/global-config/ecfg_rm_id/tokens', (_req, res) => {
      listCount += 1;
      res.json([
        { id: 'tokid_a', label: 'prod', partialToken: 'aaaa********' },
        { id: 'tokid_b', label: 'dev', partialToken: 'bbbb********' },
      ]);
    });
    let deleteBody: unknown;
    client.scenario.delete(
      '/v1/global-config/ecfg_rm_id/tokens',
      (req, res) => {
        deleteBody = req.body;
        res.status(204).end();
      }
    );

    client.setArgv(
      'global-config',
      'tokens',
      'ecfg_rm_id',
      '--remove',
      'tokid_a',
      '--remove',
      'tokid_b',
      '--yes',
      '--format',
      'json'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    expect(listCount).toBe(1);
    expect(deleteBody).toEqual({ ids: ['tokid_a', 'tokid_b'] });
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toEqual({
      status: 'ok',
      revoked: 2,
      warnings: [expect.objectContaining({ reason: 'deprecated' })],
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:tokens', value: 'tokens' },
      { key: 'argument:id-or-slug', value: 'ecfg_rm_id' },
      { key: 'option:remove', value: '[REDACTED]' },
      { key: 'flag:yes', value: 'TRUE' },
      { key: 'option:format', value: 'json' },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it('revokes by token string when --remove values do not match known ids', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_rm_tok', slug: 's' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_rm_tok/tokens', (_req, res) => {
      res.json([
        { id: 'tokid_x', label: 'prod', partialToken: 'xxxx********' },
        { id: 'tokid_pa', partialToken: 'plai********' },
      ]);
    });
    let deleteBody: unknown;
    client.scenario.delete(
      '/v1/global-config/ecfg_rm_tok/tokens',
      (req, res) => {
        deleteBody = req.body;
        res.status(204).end();
      }
    );

    client.setArgv(
      'global-config',
      'tokens',
      'ecfg_rm_tok',
      '--remove',
      'plaintext_a',
      '--remove',
      'plaintext_b',
      '--yes',
      '--format',
      'json'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    expect(deleteBody).toEqual({
      tokens: ['plaintext_a', 'plaintext_b'],
    });
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toEqual({
      status: 'ok',
      revoked: 2,
      warnings: [expect.objectContaining({ reason: 'deprecated' })],
    });
  });

  it('splits a mixed --remove list into ids and tokens', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_rm_mix', slug: 's' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_rm_mix/tokens', (_req, res) => {
      res.json([
        { id: 'tokid_known', label: 'prod', partialToken: 'kkkk********' },
        { id: 'tokid_pl', partialToken: 'plai********' },
      ]);
    });
    let deleteBody: unknown;
    client.scenario.delete(
      '/v1/global-config/ecfg_rm_mix/tokens',
      (req, res) => {
        deleteBody = req.body;
        res.status(204).end();
      }
    );

    client.setArgv(
      'global-config',
      'tokens',
      'ecfg_rm_mix',
      '--remove',
      'tokid_known',
      '--remove',
      'plaintext_legacy',
      '--yes',
      '--format',
      'json'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    expect(deleteBody).toEqual({
      tokens: ['plaintext_legacy'],
      ids: ['tokid_known'],
    });
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toEqual({
      status: 'ok',
      revoked: 2,
      warnings: [expect.objectContaining({ reason: 'deprecated' })],
    });
  });

  it('lists tokens with partialToken (masked value) in table output', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_tok', slug: 'my-store' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_tok/tokens', (_req, res) => {
      res.json([
        {
          id: 'tok_abc123',
          label: 'production',
          partialToken: 'ecr********',
          createdAt: 1_713_528_000_000,
        },
      ]);
    });

    client.setArgv('global-config', 'tokens', 'my-store');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('tok_abc123');
    expect(output).toContain('ecr********');
    expect(output).toContain('production');
  });

  it('lists tokens with partialToken in JSON output', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_tok', slug: 'my-store' }]);
    });
    client.scenario.get('/v1/global-config/ecfg_tok/tokens', (_req, res) => {
      res.json([
        {
          id: 'tok_abc123',
          label: 'production',
          partialToken: 'ecr********',
          createdAt: 1_713_528_000_000,
        },
      ]);
    });

    client.setArgv('global-config', 'tokens', 'my-store', '--format', 'json');
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out).toEqual([
      {
        id: 'tok_abc123',
        label: 'production',
        partialToken: 'ecr********',
        createdAt: 1_713_528_000_000,
      },
    ]);
  });

  it('does not emit plaintext `token` in --format json list output', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_list_tokens', slug: 's' }]);
    });
    // Simulate a mixed-version window where the API still returns plaintext
    // `token` on the list endpoint (pre-FLA-2777). The CLI must strip it from
    // JSON output regardless.
    client.scenario.get(
      '/v1/global-config/ecfg_list_tokens/tokens',
      (_req, res) => {
        res.json([
          {
            id: 'tokid_a',
            label: 'prod',
            partialToken: 'aaaa********',
            token: 'plaintext_leak_a',
            createdAt: 1_700_000_000_000,
          },
          {
            id: 'tokid_b',
            label: 'dev',
            partialToken: 'bbbb********',
            token: 'plaintext_leak_b',
            createdAt: 1_700_000_001_000,
          },
        ]);
      }
    );

    client.setArgv(
      'global-config',
      'tokens',
      'ecfg_list_tokens',
      '--format',
      'json'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const raw = client.stdout.getFullOutput();
    expect(raw).not.toContain('plaintext_leak_a');
    expect(raw).not.toContain('plaintext_leak_b');
    const out = JSON.parse(raw.trim());
    expect(out).toEqual([
      {
        id: 'tokid_a',
        label: 'prod',
        partialToken: 'aaaa********',
        createdAt: 1_700_000_000_000,
      },
      {
        id: 'tokid_b',
        label: 'dev',
        partialToken: 'bbbb********',
        createdAt: 1_700_000_001_000,
      },
    ]);
    for (const row of out) {
      expect(row).not.toHaveProperty('token');
    }
  });

  it('lists backups in table output', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_backups', slug: 'my-store' }]);
    });
    client.scenario.get(
      '/v1/global-config/ecfg_backups/backups',
      (req, res) => {
        expect(req.query.teamId).toBe('team_ec_test');
        expect(req.query.limit).toBe('2');
        expect(req.query.next).toBe('cursor_in');
        expect(req.query.metadata).toBe('true');
        res.json({
          backups: [
            {
              id: 'backup_version_1',
              lastModified: 1_713_528_000_000,
              metadata: {
                updatedBy: 'user_123',
                itemsCount: 3,
                itemsBytes: 128,
              },
            },
          ],
          pagination: { hasNext: true, next: 'cursor_next' },
        });
      }
    );
    client.setArgv(
      'global-config',
      'backups',
      'my-store',
      '--limit',
      '2',
      '--next',
      'cursor_in'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const output = client.stderr.getFullOutput();
    expect(output).toContain('backup_version_1');
    expect(output).not.toContain('updated by');
    expect(output).not.toContain('user_123');
    expect(output).toContain(
      'global-config backups my-store --limit 2 --next cursor_next'
    );
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:backups', value: 'backups' },
      { key: 'argument:id-or-slug', value: 'my-store' },
      { key: 'option:limit', value: '2' },
      { key: 'option:next', value: '[REDACTED]' },
    ]);
  });

  it('gets a backup by version id as JSON', async () => {
    client.scenario.get('/v1/global-config', (_req, res) => {
      res.json([{ id: 'ecfg_backup_get', slug: 'my-store' }]);
    });
    client.scenario.get(
      '/v1/global-config/ecfg_backup_get/backups/backup_version_get',
      (req, res) => {
        expect(req.query.teamId).toBe('team_ec_test');
        res.json({
          id: 'backup_version_get',
          lastModified: 1_713_528_000_000,
          backup: {
            slug: 'my-store',
            digest: 'digest_a',
            updatedAt: 1_713_528_000_000,
            items: {
              flag: {
                value: true,
                createdAt: 1_713_528_000_000,
                updatedAt: 1_713_528_000_000,
              },
            },
          },
          metadata: { itemsCount: 1, itemsBytes: 64 },
        });
      }
    );

    client.setArgv(
      'global-config',
      'backups',
      'my-store',
      '--backup-version',
      'backup_version_get',
      '--format',
      'json'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(0);
    const out = JSON.parse(client.stdout.getFullOutput().trim());
    expect(out.backup.digest).toBe('digest_a');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:backups', value: 'backups' },
      { key: 'argument:id-or-slug', value: 'my-store' },
      { key: 'option:backup-version', value: 'backup_version_get' },
      { key: 'option:format', value: 'json' },
    ]);
  });

  describe('backups --restore approval', () => {
    let restored: Array<[string, string]>;
    let stores: Array<{
      id: string;
      slug: string;
      digest?: string;
      itemCount?: number;
    }>;
    let restoreFails: boolean;

    const backup = {
      id: 'bk_1',
      lastModified: 1_713_528_000_000,
      backup: { digest: 'bd_1', items: { a: {}, b: {} } },
      metadata: { itemsCount: 2 },
    };
    const digest = () =>
      effectsDigest({
        id: 'ecfg_rst',
        storeDigest: stores[0].digest,
        backup: 'bk_1',
        backupDigest: 'bd_1',
      });
    const restore = [
      'global-config',
      'backups',
      'my-store',
      '--restore',
      'bk_1',
    ];
    const effect =
      'Replaces the items of Global Config my-store (4 items now) with the 2 items in backup bk_1, saved 2024-04-19T12:00:00.000Z.';
    // Backup IDs are S3 version IDs, which may hold `+` (AWS's own example).
    const S3_VERSION_ID = '3sL4kqtJlcpXroDTDmJ+rmSpXd3dIbrHY';

    beforeEach(() => {
      restored = [];
      restoreFails = false;
      stores = [
        { id: 'ecfg_rst', slug: 'my-store', digest: 'd_now', itemCount: 4 },
      ];
      client.scenario.get('/v1/global-config', (_req, res) => {
        res.json(stores);
      });
      client.scenario.get(
        '/v1/global-config/:id/backups/:version',
        (req, res) => {
          if (
            req.params.id === 'ecfg_rst' &&
            ['bk_1', S3_VERSION_ID].includes(req.params.version)
          ) {
            res.json(
              req.params.version === S3_VERSION_ID
                ? { ...backup, id: S3_VERSION_ID }
                : backup
            );
            return;
          }
          res.status(404).json({
            error: { code: 'not_found', message: 'Backup not found' },
          });
        }
      );
      client.scenario.post(
        '/v1/global-config/:id/backups/:version/restore',
        (req, res) => {
          if (restoreFails) {
            res.status(403).json({
              error: { code: 'forbidden', message: 'Not allowed to restore' },
            });
            return;
          }
          restored.push([req.params.id, req.params.version]);
          res.json({
            status: 'ok',
            restoredFrom: req.params.version,
            previousDigest: 'd_now',
            digest: 'd_after',
          });
        }
      );
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function agentStop() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    function payload() {
      return JSON.parse(client.stdout.getFullOutput());
    }

    function mockExit() {
      return vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);
    }

    it('shows a person the backup and restores it when they answer yes', async () => {
      client.setArgv(...restore);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput(
        'Restore backup bk_1 for Global Config my-store?'
      );
      const stderr = client.stderr.getFullOutput();
      // People are asked before the backup is read, as before.
      expect(stderr).toContain(
        'Replaces the items of Global Config my-store (4 items now) with the items in backup bk_1.'
      );
      expect(stderr).toContain(
        'Items not in the backup are deleted, and the change is live immediately.'
      );
      expect(stderr).toContain(
        "The current items stay in the store's latest backup."
      );
      expect(stderr).not.toContain('This cannot be undone.');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
      expect(client.stderr.getFullOutput()).toContain(
        'Restored Global Config ecfg_rst from backup bk_1.'
      );
    });

    it('restores nothing when a person answers no, and exits 0', async () => {
      client.setArgv(...restore);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Restore backup bk_1');
      client.stdin.write('n\n');

      expect(await exitCode).toBe(0);
      expect(restored).toEqual([]);
    });

    it('restores for a person who answered yes, as before, even if the store changed meanwhile', async () => {
      client.setArgv(...restore);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Restore backup bk_1');
      stores[0].digest = 'd_changed';
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(...restore, '--non-interactive');

      expect(await globalConfig(client)).toBe(1);
      expect(restored).toEqual([]);
      const body = payload();
      expect(body).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(body.next[0].command).toContain('--confirm-name my-store');
      expect(body.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv(...restore, '--yes');

      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-store.'
      );
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      client.stdin.isTTY = false;
      client.setArgv(...restore, '--yes', '--format', 'json');

      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
      const body = payload();
      expect(body).toMatchObject({
        status: 'ok',
        restoredFrom: 'bk_1',
        previousDigest: 'd_now',
        digest: 'd_after',
      });
      expect(body.warnings).toEqual([
        expect.objectContaining({ reason: 'deprecated' }),
      ]);
    });

    it('keeps the --yes deprecation in a JSON error after approval', async () => {
      restoreFails = true;
      client.nonInteractive = true;
      client.stdin.isTTY = false;
      client.setArgv(...restore, '--yes', '--format', 'json');
      const exit = mockExit();

      await expect(globalConfig(client)).rejects.toThrow('exit');
      expect(exit).toHaveBeenCalledWith(1);
      const body = payload();
      // A 403 keeps its own reason, not a generic `api_error`.
      expect(body).toMatchObject({ status: 'error', reason: 'forbidden' });
      expect(body.warnings).toEqual([
        expect.objectContaining({ reason: 'deprecated' }),
      ]);
    });

    it.each([
      ['y', [['ecfg_rst', 'bk_1']]],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv(...restore);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput(
        'Restore backup bk_1 for Global Config my-store? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toBe(0);
      expect(restored).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      agentStop();
      client.setArgv(...restore, ...flags);

      expect(await globalConfig(client)).toBe(2);
      expect(restored).toEqual([]);
      const body = payload();
      expect(body).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'Global Config',
          target: 'my-store',
          effectsDigest: digest(),
        },
      });
      expect(body.data.effects[0]).toBe(effect);
      const { command } = body.next[0];
      expect(command).toContain('--confirm-name my-store');
      expect(command).toContain(`--effects-digest ${digest()}`);
      expect(command).not.toContain('--yes');
    });

    it('restores the backup for an agent with --confirm-name and the digest', async () => {
      agentStop();
      client.setArgv(
        ...restore,
        '--confirm-name',
        'my-store',
        '--effects-digest',
        digest()
      );

      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
    });

    it('restores nothing for an agent when Global Config returns a different backup', async () => {
      const original = backup.id;
      backup.id = 'bk_other';
      try {
        agentStop();
        client.setArgv(...restore, '--confirm-name', 'my-store');
        const exit = mockExit();

        await expect(globalConfig(client)).rejects.toThrow('exit');
        expect(exit).toHaveBeenCalledWith(1);
        expect(restored).toEqual([]);
        expect(payload().message).toBe(
          "Can't restore Global Config my-store from backup bk_1. Global Config returned a different backup. Nothing was restored."
        );
      } finally {
        backup.id = original;
      }
    });

    it("doesn't read the backup before restoring for --yes, as before", async () => {
      const original = backup.id;
      backup.id = 'bk_other';
      try {
        client.stdin.isTTY = false;
        client.setArgv(...restore, '--yes');

        expect(await globalConfig(client)).toBe(0);
        expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
      } finally {
        backup.id = original;
      }
    });

    it.each<[string, () => () => void]>([
      [
        'the store',
        () => {
          const saved = stores[0].digest;
          delete stores[0].digest;
          return () => {
            stores[0].digest = saved;
          };
        },
      ],
      [
        'the backup',
        () => {
          const saved = backup.backup.digest;
          (backup.backup as { digest?: string }).digest = undefined;
          return () => {
            backup.backup.digest = saved;
          };
        },
      ],
    ])('restores nothing for an agent when %s has no digest to check', async (_what, strip) => {
      const undo = strip();
      try {
        agentStop();
        client.setArgv(...restore, '--confirm-name', 'my-store');
        const exit = mockExit();

        await expect(globalConfig(client)).rejects.toThrow('exit');
        expect(exit).toHaveBeenCalledWith(1);
        expect(restored).toEqual([]);
        expect(payload().message).toContain(
          "Global Config didn't report the digest needed to check it. Nothing was restored."
        );
      } finally {
        undo();
      }
    });

    it('restores for --yes when the store has no digest, as before', async () => {
      delete stores[0].digest;
      client.stdin.isTTY = false;
      client.setArgv(...restore, '--yes');

      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
    });

    it("doesn't refuse a person's unusual backup ID, as before", async () => {
      client.stdin.isTTY = false;
      client.setArgv(
        'global-config',
        'backups',
        'my-store',
        '--restore',
        'bk_1&calc.exe',
        '--yes'
      );

      // The API answers the restore; the CLI no longer refuses it first.
      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1&calc.exe']]);
    });

    it("doesn't refuse an agent's S3-style backup ID, and stops for approval", async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'backups',
        'my-store',
        '--restore',
        S3_VERSION_ID
      );

      expect(await globalConfig(client)).toBe(2);
      expect(restored).toEqual([]);
      const result = payload();
      expect(result.reason).toBe('confirmation_required');
      expect(result.next[0].command).toContain('--confirm-name my-store');
    });

    it('finds the linked project without running git for a restore', async () => {
      client.setArgv(...restore, '--yes');

      expect(await globalConfig(client)).toBe(0);
      expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    });

    it('finds the linked project without running git for every subcommand', async () => {
      client.scenario.get('/v1/global-config/:id/backups', (_req, res) => {
        res.json({ backups: [], pagination: { hasNext: false } });
      });
      client.setArgv('global-config', 'backups', 'my-store');

      await globalConfig(client);
      expect(client.filesystemOnlyRepoDiscovery).toBe(true);
    });

    it('restores nothing for an agent whose digest is stale', async () => {
      const previewed = digest();
      stores[0].digest = 'd_changed';
      agentStop();
      client.setArgv(
        ...restore,
        '--confirm-name',
        'my-store',
        '--effects-digest',
        previewed
      );

      expect(await globalConfig(client)).toBe(1);
      expect(restored).toEqual([]);
      expect(payload()).toMatchObject({
        status: 'action_required',
        reason: 'effects_changed',
      });
    });

    it('restores nothing when --confirm-name names another store', async () => {
      client.setArgv(...restore, '--confirm-name', 'other');

      expect(await globalConfig(client)).toBe(2);
      expect(restored).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other", not the Global Config slug "my-store". Nothing was changed.'
      );
    });

    it('checks the store exists before asking for approval', async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'backups',
        'missing-store',
        '--restore',
        'bk_1'
      );
      const exit = mockExit();

      await expect(globalConfig(client)).rejects.toThrow('exit');
      expect(exit).toHaveBeenCalledWith(1);
      expect(restored).toEqual([]);
      expect(payload()).toMatchObject({
        status: 'error',
        reason: 'not_found',
        message:
          'No Global Config matches "missing-store" in the current team.',
        next: [{ command: 'vercel global-config list' }],
      });
    });

    it('checks the backup exists before asking for approval', async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'backups',
        'my-store',
        '--restore',
        'bk_missing'
      );
      const exit = mockExit();

      await expect(globalConfig(client)).rejects.toThrow('exit');
      expect(exit).toHaveBeenCalledWith(1);
      expect(restored).toEqual([]);
      expect(payload()).toMatchObject({
        status: 'error',
        reason: 'not_found',
        message: 'No backup "bk_missing" for Global Config my-store.',
        next: [{ command: 'vercel global-config backups ecfg_rst' }],
      });
    });

    it('names a store typed as other than one plain word by its ID', async () => {
      stores = [
        { id: 'ecfg_rst', slug: 'x&calc.exe', digest: 'd_now', itemCount: 4 },
      ];
      agentStop();
      client.setArgv(
        'global-config',
        'backups',
        'x&calc.exe',
        '--restore',
        'bk_1'
      );

      expect(await globalConfig(client)).toBe(2);
      expect(restored).toEqual([]);
      const { command } = payload().next[0];
      expect(command).toContain(
        'vercel global-config backups ecfg_rst --restore bk_1'
      );
      expect(command).toContain('--confirm-name ecfg_rst');
      expect(command).not.toContain('calc.exe');
    });

    it("still asks when the token can't read the team", async () => {
      // No /teams mock for this team, so reading it fails.
      client.config.currentTeam = 'team_noread';
      client.setArgv(...restore);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Restore backup bk_1');
      expect(client.stderr.getFullOutput()).toContain('team_noread');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(...restore, '--confirm-name', 'my-store');

      expect(await globalConfig(client)).toBe(0);
      expect(restored).toEqual([['ecfg_rst', 'bk_1']]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:backups', value: 'backups' },
        { key: 'argument:id-or-slug', value: 'my-store' },
        { key: 'option:restore', value: 'bk_1' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  it('validates --patch before slug rename when both --slug and --patch are provided', async () => {
    let putCalled = false;
    client.scenario.put('/v1/global-config/ecfg_update_order', (_req, res) => {
      putCalled = true;
      res.json({ id: 'ecfg_update_order', slug: 'new-slug' });
    });

    client.setArgv(
      'global-config',
      'update',
      'ecfg_update_order',
      '--slug',
      'new-slug',
      '--patch',
      '{}'
    );
    const exitCode = await globalConfig(client);
    expect(exitCode).toBe(1);
    expect(putCalled).toBe(false);
    await expect(client.stderr).toOutput('`--patch` must be');
  });

  describe('linked project scope', () => {
    it('uses the linked project team instead of the globally configured team', async () => {
      // Globally we are scoped to a different team. The linked project's
      // team should win so users see Global Configs from the project they
      // are currently working on.
      client.config.currentTeam = 'team_other';

      useTeams('team_linked_ec');
      useProject(
        {
          ...defaultProject,
          id: 'global-config-linked',
          name: 'global-config-linked',
          accountId: 'team_linked_ec',
        },
        []
      );
      client.scenario.get('/teams/team_linked_ec', (_req, res) => {
        res.json({
          id: 'team_linked_ec',
          slug: 'linked-ec',
          name: 'Linked EC',
          billing: { plan: 'pro', period: { start: 0, end: 0 }, addons: [] },
        });
      });

      let observedTeamId: string | undefined;
      client.scenario.get('/v1/global-config', (req, res) => {
        observedTeamId = req.query.teamId as string | undefined;
        res.json([{ id: 'ecfg_linked', slug: 'flags' }]);
      });

      client.cwd = setupUnitFixture('commands/global-config/linked');
      client.setArgv('global-config', 'list');
      const exitCode = await globalConfig(client);
      expect(exitCode).toBe(0);
      expect(observedTeamId).toBe('team_linked_ec');
    });

    it('falls back to the globally configured team when not linked', async () => {
      // No fixture / no `.vercel/project.json` here, so the helper
      // should leave `currentTeam` untouched.
      let observedTeamId: string | undefined;
      client.scenario.get('/v1/global-config', (req, res) => {
        observedTeamId = req.query.teamId as string | undefined;
        res.json([]);
      });

      client.setArgv('global-config', 'list');
      const exitCode = await globalConfig(client);
      expect(exitCode).toBe(0);
      expect(observedTeamId).toBe('team_ec_test');
    });
  });

  describe('--non-interactive', () => {
    afterEach(() => {
      vi.restoreAllMocks();
      client.nonInteractive = false;
    });

    it('outputs JSON error when get cannot resolve slug', async () => {
      client.scenario.get('/v1/global-config', (_req, res) => {
        res.json([]);
      });

      vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
        throw new Error(`exit:${code ?? 0}`);
      }) as () => never);

      client.nonInteractive = true;
      client.setArgv(
        'global-config',
        'get',
        'unknown-slug',
        '--non-interactive'
      );

      await expect(globalConfig(client)).rejects.toThrow('exit:1');

      const payload = JSON.parse(client.stdout.getFullOutput().trim());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'not_found',
      });
    });
  });

  describe('subcommand name', () => {
    function useCreation() {
      client.scenario.post('/v1/global-config', (_req, res) => {
        res.json({ id: 'ecfg_new', slug: 'flags' });
      });
    }

    it('warns when invoked as the deprecated add name', async () => {
      useCreation();
      client.setArgv('global-config', 'add', 'flags');

      expect(await globalConfig(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel global-config add` is deprecated. Use `vercel global-config create`.'
      );
    });

    it('does not warn when invoked as create', async () => {
      useCreation();
      client.setArgv('global-config', 'create', 'flags');

      expect(await globalConfig(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    });
  });

  describe('delete', () => {
    beforeEach(() => {
      client.scenario.get('/v1/global-config', (_req, res) => {
        res.json([{ id: 'ecfg_del', slug: 'my-store' }]);
      });
      client.scenario.delete('/v1/global-config/ecfg_del', (_req, res) => {
        res.json({});
      });
    });

    it.each([
      'delete',
      'rm',
      'del',
    ])('deletes as %s without a warning', async name => {
      client.setArgv('global-config', name, 'my-store', '--yes');
      expect(await globalConfig(client)).toBe(0);
      await expect(client.stderr).toOutput('Global Config ecfg_del deleted.');
      expect(client.stderr.getFullOutput()).not.toContain(
        `\`vercel global-config ${name}\` is deprecated`
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete', value: name },
        { key: 'argument:id-or-slug', value: 'my-store' },
        { key: 'flag:yes', value: 'TRUE' },
        { key: 'approval', value: 'severe:yes' },
      ]);
    });

    it('warns that remove is deprecated', async () => {
      client.setArgv('global-config', 'remove', 'my-store', '--yes');
      expect(await globalConfig(client)).toBe(0);
      await expect(client.stderr).toOutput(
        '`vercel global-config remove` is deprecated. Use `vercel global-config delete`.'
      );
    });
  });

  describe('delete approval', () => {
    let deleted: string[];
    let stores: Array<{ id: string; slug: string }>;

    beforeEach(() => {
      deleted = [];
      stores = [{ id: 'ecfg_del', slug: 'my-store' }];
      client.scenario.get('/v1/global-config', (_req, res) => {
        res.json(stores);
      });
      client.scenario.delete('/v1/global-config/:id', (req, res) => {
        deleted.push(req.params.id);
        res.json({});
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    function agentStop() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    function payload() {
      return JSON.parse(client.stdout.getFullOutput());
    }

    it('asks a person y/N, as before, then deletes', async () => {
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      const text = vi.spyOn(client.input, 'text');
      client.setArgv('global-config', 'delete', 'my-store');

      expect(await globalConfig(client)).toBe(0);
      expect(confirm).toHaveBeenCalledWith(
        `Delete Global Config ${chalk.bold('ecfg_del')} (${chalk.bold('my-store')})?`,
        false
      );
      expect(text).not.toHaveBeenCalled();
      expect(deleted).toEqual(['ecfg_del']);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        'Deletes Global Config ecfg_del and all its items.'
      );
      expect(stderr).toContain('This cannot be undone.');
    });

    it("still asks when the token can't read the team", async () => {
      // No /teams mock for this team, so reading it fails.
      client.config.currentTeam = 'team_noread';
      const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      client.setArgv('global-config', 'delete', 'my-store');

      expect(await globalConfig(client)).toBe(0);
      expect(confirm).toHaveBeenCalled();
      expect(deleted).toEqual(['ecfg_del']);
      expect(client.stderr.getFullOutput()).toContain('team_noread');
    });

    it('names a store typed as other than one plain word by its ID', async () => {
      stores = [{ id: 'ecfg_del', slug: 'x&calc.exe' }];
      agentStop();
      client.setArgv('global-config', 'delete', 'x&calc.exe');

      expect(await globalConfig(client)).toBe(2);
      expect(deleted).toEqual([]);
      const { command } = payload().next[0];
      expect(command).toContain('vercel global-config delete ecfg_del ');
      expect(command).toContain('--confirm-name ecfg_del');
      expect(command).not.toContain('calc.exe');
    });

    it('deletes nothing when a person answers no, and exits 0 as before', async () => {
      vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
      client.setArgv('global-config', 'delete', 'my-store');

      expect(await globalConfig(client)).toBe(0);
      expect(deleted).toEqual([]);
    });

    it('still asks an agent on a terminal to type the slug', async () => {
      client.isAgent = true;
      client.stdin.isTTY = true;
      const confirm = vi.spyOn(client.input, 'confirm');
      const text = vi.spyOn(client.input, 'text').mockResolvedValue('my-store');
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--non-interactive=false'
      );

      expect(await globalConfig(client)).toBe(0);
      // The typed-name prompt says what the target is: a slug here.
      expect(text).toHaveBeenCalledWith({
        message: 'To confirm, type the Global Config slug "my-store":',
      });
      expect(confirm).not.toHaveBeenCalled();
      expect(deleted).toEqual(['ecfg_del']);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--non-interactive'
      );

      expect(await globalConfig(client)).toBe(1);
      expect(deleted).toEqual([]);
      const result = payload();
      expect(result).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(result.next[0].command).toContain('--confirm-name my-store');
      expect(result.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('global-config', 'delete', 'my-store', '--yes');

      expect(await globalConfig(client)).toBe(0);
      expect(deleted).toEqual(['ecfg_del']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name my-store'
      );
    });

    it.each([
      ['y', ['ecfg_del']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('global-config', 'delete', 'my-store');
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Delete Global Config ');
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'Delete Global Config ecfg_del (my-store)? (y/N)'
      );
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toBe(0);
      expect(deleted).toEqual(expected);
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      client.stdin.isTTY = false;
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--yes',
        '--format',
        'json'
      );

      expect(await globalConfig(client)).toBe(0);
      expect(payload()).toEqual({
        status: 'ok',
        id: 'ecfg_del',
        message: 'Global Config ecfg_del deleted.',
        warnings: [expect.objectContaining({ reason: 'deprecated' })],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, with the digest and the command to run', async flags => {
      agentStop();
      client.setArgv('global-config', 'delete', 'my-store', ...flags);

      expect(await globalConfig(client)).toBe(2);
      expect(deleted).toEqual([]);
      const result = payload();
      expect(result).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'severe',
          kind: 'delete',
          noun: 'Global Config',
          target: 'my-store',
          effects: [
            'Deletes Global Config ecfg_del and all its items.',
            'This cannot be undone.',
          ],
        },
      });
      const digest = result.data.effectsDigest;
      expect(digest).toMatch(/^[0-9a-f]{16}$/);
      expect(result.next[0].command).toContain('--confirm-name my-store');
      expect(digest).toBe(effectsDigest({ id: 'ecfg_del' }));
      expect(result.next[0].command).toContain(`--effects-digest ${digest}`);
      expect(result.next[0].command).not.toContain('--yes');
    });

    // What the preview of `ecfg_del` hands an agent.
    const digest = effectsDigest({ id: 'ecfg_del' });

    it('deletes for an agent with the name, digest and team', async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--confirm-name',
        'my-store',
        '--effects-digest',
        digest,
        '--scope',
        'ec-team'
      );

      expect(await globalConfig(client)).toBe(0);
      expect(deleted).toEqual(['ecfg_del']);
    });

    it('deletes nothing for an agent without an explicit team', async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--confirm-name',
        'my-store',
        '--effects-digest',
        digest
      );

      expect(await globalConfig(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(payload().reason).toBe('missing_scope');
    });

    it('deletes nothing when the store was recreated since the preview', async () => {
      agentStop();
      stores = [{ id: 'ecfg_new', slug: 'my-store' }];
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--confirm-name',
        'my-store',
        '--effects-digest',
        digest,
        '--scope',
        'ec-team'
      );

      await globalConfig(client);
      expect(deleted).toEqual([]);
      expect(payload().reason).toBe('effects_changed');
    });

    it('deletes nothing when --confirm-name names another store', async () => {
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--confirm-name',
        'other'
      );

      expect(await globalConfig(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "other", not the Global Config slug "my-store". Nothing was changed.'
      );
    });

    it('checks the store exists before asking for approval', async () => {
      agentStop();
      client.setArgv('global-config', 'delete', 'missing');
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      await expect(globalConfig(client)).rejects.toThrow('exit');
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(payload().reason).toBe('not_found');
      expect(deleted).toEqual([]);
    });

    it('deletes the store with that ID over one whose slug matches it', async () => {
      stores = [
        { id: 'ecfg_b', slug: 'ecfg_a' },
        { id: 'ecfg_a', slug: 'a-store' },
      ];
      client.stdin.isTTY = false;
      client.setArgv('global-config', 'delete', 'ecfg_a', '--yes');

      expect(await globalConfig(client)).toBe(0);
      expect(deleted).toEqual(['ecfg_a']);
    });

    it('names a store by its ID when its slug is not one plain word', async () => {
      stores = [{ id: 'ecfg_odd', slug: 'x & calc.exe' }];
      agentStop();
      client.setArgv('global-config', 'delete', 'ecfg_odd');

      expect(await globalConfig(client)).toBe(2);
      const result = payload();
      expect(result.data.target).toBe('ecfg_odd');
      expect(result.next[0].command).toContain('--confirm-name ecfg_odd');
      expect(JSON.stringify(result)).not.toContain('calc.exe');
    });

    it('tracks the approval and redacts the approval values', async () => {
      agentStop();
      client.setArgv(
        'global-config',
        'delete',
        'my-store',
        '--confirm-name',
        'my-store',
        '--effects-digest',
        digest,
        '--scope',
        'ec-team'
      );

      await globalConfig(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete', value: 'delete' },
        { key: 'argument:id-or-slug', value: 'my-store' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'option:effects-digest', value: '[REDACTED]' },
        { key: 'approval', value: 'severe:approved' },
      ]);
    });
  });

  describe('tokens --remove approval', () => {
    let deleteBodies: unknown[];
    let rows: Array<{ id: string; label?: string; partialToken?: string }>;
    let stores: Array<{ id: string; slug: string }>;

    beforeEach(() => {
      deleteBodies = [];
      rows = [
        { id: 'tokid_a', label: 'prod', partialToken: 'secr********' },
        { id: 'tokid_b', label: 'dev', partialToken: 'othe********' },
      ];
      stores = [{ id: 'ecfg_tok', slug: 'tok-store' }];
      client.scenario.get('/v1/global-config', (_req, res) => {
        res.json(stores);
      });
      client.scenario.get('/v1/global-config/ecfg_tok/tokens', (_req, res) => {
        res.json(rows);
      });
      client.scenario.delete(
        '/v1/global-config/ecfg_tok/tokens',
        (req, res) => {
          deleteBodies.push(req.body);
          res.status(204).end();
        }
      );
    });

    function agentStop() {
      client.isAgent = true;
      client.nonInteractive = true;
    }

    function payload() {
      return JSON.parse(client.stdout.getFullOutput());
    }

    const one = ['global-config', 'tokens', 'tok-store', '--remove', 'tokid_a'];
    const bulk = [
      'global-config',
      'tokens',
      'tok-store',
      '--remove',
      'tokid_a',
      '--remove',
      'tokid_b',
    ];

    it('shows a person the token and revokes it when they answer yes', async () => {
      client.setArgv(...one);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Revoke token tokid_a?');
      expect(client.stderr.getFullOutput()).toContain(
        'Revokes token tokid_a (prod) on Global Config tok-store.'
      );
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(deleteBodies).toEqual([{ ids: ['tokid_a'] }]);
    });

    it('revokes nothing when a person answers no, and exits 0', async () => {
      client.setArgv(...one);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Revoke token');
      client.stdin.write('n\n');

      expect(await exitCode).toBe(0);
      expect(deleteBodies).toEqual([]);
    });

    it("still asks when the token can't read the team", async () => {
      // No /teams mock for this team, so reading it fails.
      client.config.currentTeam = 'team_noread';
      client.setArgv(...one);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Revoke token tokid_a?');
      expect(client.stderr.getFullOutput()).toContain('team_noread');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(deleteBodies).toEqual([{ ids: ['tokid_a'] }]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(...one, '--non-interactive');

      expect(await globalConfig(client)).toBe(1);
      expect(deleteBodies).toEqual([]);
      const result = payload();
      expect(result).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
      });
      expect(result.next[0].command).toContain('--confirm-name tokid_a');
    });

    it('stops an agent revoking one token, naming the token', async () => {
      agentStop();
      client.setArgv(...one, '--yes');

      expect(await globalConfig(client)).toBe(2);
      expect(deleteBodies).toEqual([]);
      const result = payload();
      expect(result).toMatchObject({
        status: 'action_required',
        data: {
          consequence: 'destructive',
          kind: 'revoke',
          target: 'tokid_a',
        },
        next: [
          {
            command:
              'vercel global-config tokens tok-store --remove tokid_a --confirm-name tokid_a',
          },
        ],
      });
      expect(result.data.effectsDigest).toBeUndefined();
    });

    it.each([
      ['y', [{ ids: ['tokid_a'] }]],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv(...one);
      const exitCode = globalConfig(client);

      await expect(client.stderr).toOutput('Revoke token tokid_a? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toBe(0);
      expect(deleteBodies).toEqual(expected);
    });

    it('revokes one token for an agent that names it', async () => {
      agentStop();
      client.setArgv(...one, '--confirm-name', 'tokid_a');

      expect(await globalConfig(client)).toBe(0);
      expect(deleteBodies).toEqual([{ ids: ['tokid_a'] }]);
    });

    it('revokes nothing when the approval names another token', async () => {
      // The approval for token A, reused for token B.
      agentStop();
      client.setArgv(
        'global-config',
        'tokens',
        'tok-store',
        '--remove',
        'tokid_b',
        '--confirm-name',
        'tokid_a'
      );

      expect(await globalConfig(client)).toBe(2);
      expect(deleteBodies).toEqual([]);
    });

    it('revokes nothing when the approval names only the store', async () => {
      agentStop();
      client.setArgv(...one, '--confirm-name', 'tok-store');

      expect(await globalConfig(client)).toBe(2);
      expect(deleteBodies).toEqual([]);
    });

    it('stops an agent revoking several tokens, naming each one', async () => {
      agentStop();
      client.setArgv(...bulk);

      expect(await globalConfig(client)).toBe(2);
      expect(deleteBodies).toEqual([]);
      expect(payload().next[0].command).toBe(
        'vercel global-config tokens tok-store --remove tokid_a --remove tokid_b --confirm-name tokid_a --confirm-name tokid_b'
      );
    });

    it('revokes several tokens for an agent that names them all', async () => {
      agentStop();
      client.setArgv(
        ...bulk,
        '--confirm-name',
        'tokid_a',
        '--confirm-name',
        'tokid_b'
      );

      expect(await globalConfig(client)).toBe(0);
      expect(deleteBodies).toEqual([{ ids: ['tokid_a', 'tokid_b'] }]);
    });

    it('revokes nothing when the approval leaves out a token in the set', async () => {
      agentStop();
      client.setArgv(...bulk, '--confirm-name', 'tokid_a');

      expect(await globalConfig(client)).toBe(2);
      expect(deleteBodies).toEqual([]);
    });

    describe('a token given by value', () => {
      const byValue = [
        'global-config',
        'tokens',
        'tok-store',
        '--remove',
        'secret_value',
      ];
      const digestFor = (secret: string) =>
        effectsDigest({
          id: 'ecfg_tok',
          ids: [],
          tokens: [createHash('sha256').update(secret).digest('hex')],
        });

      it('names the store and ties the approval to the token with a digest', async () => {
        agentStop();
        client.setArgv(...byValue);

        expect(await globalConfig(client)).toBe(2);
        expect(deleteBodies).toEqual([]);
        const result = payload();
        expect(result.data.target).toBe('tok-store');
        expect(result.data.effectsDigest).toBe(digestFor('secret_value'));
        expect(result.next[0].command).toBe(
          `vercel global-config tokens tok-store --remove <TOKEN> --confirm-name tok-store --effects-digest ${digestFor('secret_value')}`
        );
        expect(result.next[0].when).toContain(
          'Replace each <TOKEN> with the token you passed.'
        );
        expect(result.data.effects).toEqual([
          'Revokes token tokid_a (prod, secr********) on Global Config tok-store.',
          'Apps that read Global Config with them stop working.',
          'This cannot be undone.',
        ]);
      });

      it('revokes the token for an agent with its digest', async () => {
        agentStop();
        client.setArgv(
          ...byValue,
          '--confirm-name',
          'tok-store',
          '--effects-digest',
          digestFor('secret_value')
        );

        expect(await globalConfig(client)).toBe(0);
        expect(deleteBodies).toEqual([{ tokens: ['secret_value'] }]);
      });

      it("revokes nothing when another token is passed with one token's digest", async () => {
        agentStop();
        client.setArgv(
          'global-config',
          'tokens',
          'tok-store',
          '--remove',
          'other_secret',
          '--confirm-name',
          'tok-store',
          '--effects-digest',
          digestFor('secret_value')
        );

        await globalConfig(client);
        expect(deleteBodies).toEqual([]);
        expect(payload().reason).toBe('effects_changed');
      });

      it('never repeats a token given by value', async () => {
        agentStop();
        client.setArgv(...byValue, '--remove=other_secret');

        expect(await globalConfig(client)).toBe(2);
        const all =
          client.stdout.getFullOutput() + client.stderr.getFullOutput();
        expect(all).not.toContain('secret_value');
        expect(all).not.toContain('other_secret');
        expect(payload().next[0].command).toContain('--remove <TOKEN>');
        expect(payload().next[0].command).toContain(' --remove=<TOKEN> ');
      });

      it('revokes nothing for a value that is no token on the store', async () => {
        agentStop();
        client.setArgv(
          'global-config',
          'tokens',
          'tok-store',
          '--remove',
          'tokid_typo'
        );

        expect(await globalConfig(client)).toBe(1);
        expect(deleteBodies).toEqual([]);
        expect(payload()).toMatchObject({
          reason: 'not_found',
          message:
            "A --remove value isn't a token ID or token on Global Config tok-store. Nothing was revoked.",
        });
      });

      it('refuses a token passed to --confirm-name without repeating it', async () => {
        client.setArgv(...byValue, '--confirm-name', 'secret_value');

        expect(await globalConfig(client)).toBe(2);
        expect(deleteBodies).toEqual([]);
        const all =
          client.stdout.getFullOutput() + client.stderr.getFullOutput();
        expect(all).toContain(
          '--confirm-name takes the Global Config slug "tok-store", not a token. Nothing was revoked.'
        );
        expect(all).not.toContain('secret_value');
      });

      it('fails a value when the store has no tokens left', async () => {
        rows = [];
        agentStop();
        client.setArgv(...byValue);

        expect(await globalConfig(client)).toBe(1);
        expect(deleteBodies).toEqual([]);
        expect(payload()).toMatchObject({ reason: 'not_found' });
        expect(client.stdout.getFullOutput()).not.toContain('secret_value');
      });

      it('gives an agent the command to run when it names a token', async () => {
        agentStop();
        client.setArgv(...byValue, '--confirm-name', 'secret_value');

        expect(await globalConfig(client)).toBe(2);
        expect(deleteBodies).toEqual([]);
        const result = payload();
        expect(result.reason).toBe('invalid_arguments');
        expect(result.next[0].command).toBe(
          `vercel global-config tokens tok-store --remove <TOKEN> --confirm-name tok-store --effects-digest ${digestFor('secret_value')}`
        );
        expect(result.next[0].when).toContain(
          'Replace each <TOKEN> with the token you passed.'
        );
        expect(
          client.stdout.getFullOutput() + client.stderr.getFullOutput()
        ).not.toContain('secret_value');
        expect(
          client.telemetryEventStore.readonlyEvents
            .map(({ key, value }) => ({ key, value }))
            .filter(event => event.key === 'approval')
        ).toEqual([{ key: 'approval', value: 'destructive:mismatch' }]);
      });

      it('says how many tokens it revoked', async () => {
        client.stdin.isTTY = false;
        client.setArgv(...byValue, '--remove', 'other_secret', '--yes');

        expect(await globalConfig(client)).toBe(0);
        expect(deleteBodies).toEqual([
          { tokens: ['secret_value', 'other_secret'] },
        ]);
        expect(client.stderr.getFullOutput()).toContain('Revoked 2 tokens.');
      });
    });

    it('names a store typed as other than one plain word by its ID', async () => {
      stores = [{ id: 'ecfg_tok', slug: 'x&calc.exe' }];
      agentStop();
      client.setArgv(
        'global-config',
        'tokens',
        'x&calc.exe',
        '--remove',
        'tokid_a'
      );

      expect(await globalConfig(client)).toBe(2);
      const { command } = payload().next[0];
      expect(command).toBe(
        'vercel global-config tokens ecfg_tok --remove tokid_a --confirm-name tokid_a'
      );
      expect(command).not.toContain('calc.exe');
    });

    it('shows a token label from the API as remote text', async () => {
      rows = [{ id: 'tokid_a', label: 'x\u001b[2J\u0007label' }];
      agentStop();
      client.setArgv(...one);

      await globalConfig(client);
      const all = client.stdout.getFullOutput() + client.stderr.getFullOutput();
      expect(all).not.toContain('\u001b[2J');
      expect(all).not.toContain('\u0007');
    });

    it('tracks the approval and redacts the approval values', async () => {
      agentStop();
      client.setArgv(...one, '--confirm-name', 'tokid_a');

      await globalConfig(client);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:tokens', value: 'tokens' },
        { key: 'argument:id-or-slug', value: 'tok-store' },
        { key: 'option:remove', value: '[REDACTED]' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
