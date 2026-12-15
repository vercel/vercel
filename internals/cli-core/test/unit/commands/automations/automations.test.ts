import { PassThrough } from 'node:stream';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import automations from '../../../../src/commands/automations';
import runCommand from '../../../../src/commands/automations/run';
import {
  formatPermissionsForReview,
  formatPermissionsLines,
} from '../../../../src/commands/automations/format';
import {
  MalformedApiResponseError,
  normalizeAutomation,
  normalizePlan,
  normalizeRun,
  type PermissionSet,
} from '../../../../src/commands/automations/types';
import {
  parseSetConfigValues,
  progress,
  step,
} from '../../../../src/commands/automations/shared';
import output from '../../../../src/output-manager';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const VALID_SCRIPT = `
export const meta = {
  name: 'stale-previews',
  description: 'Audit stale preview deployments',
  triggers: [
    { type: 'cron', schedule: '0 3 * * *' },
    { type: 'manual', input: { dryRun: { type: 'boolean', default: false } } },
  ],
  config: {
    maxAgeDays: { type: 'integer', minimum: 1, default: 14 },
    channel: { type: 'string', default: '#ops' },
  },
  plan: {
    permissions: {
      vercel: { scopes: ['read:deployments', 'read:projects'] },
    },
    steps: [
      { id: 'list-previews', title: 'List preview deployments' },
      { id: 'summarize', title: 'Summarize stale deployments' },
    ],
  },
} satisfies Meta;

step('list-previews');
log('Checking deployments');
step('summarize');
return { ok: true };
`;

function makeAutomation(overrides: Record<string, unknown> = {}) {
  return {
    id: 'auto_01J9STALE',
    name: 'stale-previews',
    package: 'team/stale-previews',
    description: 'Audit stale preview deployments',
    source: 'api',
    status: 'enabled',
    triggers: [{ type: 'cron', schedule: '0 3 * * *' }, { type: 'manual' }],
    config: {
      schema: {
        maxAgeDays: { type: 'integer', minimum: 1, default: 14 },
        channel: { type: 'string', default: '#ops' },
      },
      values: { maxAgeDays: 14, channel: '#ops' },
    },
    planTemplate: {
      id: 'plan_template_01J9',
      automationId: 'auto_01J9STALE',
      scriptDigest: 'sha256:abc123',
      approval: 'approved',
      requestedPermissions: {
        vercel: { scopes: ['read:deployments', 'read:projects'] },
      },
      missingPermissions: {},
      approvers: [
        {
          userId: 'user_1',
          approvedAt: '2026-10-01T00:00:00Z',
          grantedPermissions: {
            vercel: { scopes: ['read:deployments', 'read:projects'] },
          },
        },
      ],
      steps: [
        { id: 'list-previews', title: 'List preview deployments' },
        { id: 'summarize', title: 'Summarize stale deployments' },
      ],
      links: {
        dashboard:
          'https://vercel.com/acme/~/agent/configure?sheet=auto_01J9STALE',
      },
    },
    capabilities: {
      replaceScript: { allowed: true },
      delete: { allowed: true },
      setConfig: { allowed: true },
      setStatus: { allowed: true },
      runManually: { allowed: true },
    },
    script: VALID_SCRIPT,
    links: {
      dashboard:
        'https://vercel.com/acme/~/agent/configure?sheet=auto_01J9STALE',
    },
    ...overrides,
  };
}

function makeBuiltinAutomation() {
  return makeAutomation({
    id: 'auto_platform_code_review',
    name: 'Code Review',
    package: 'vercel.com/code-review',
    source: 'builtin',
    capabilities: {
      replaceScript: {
        allowed: false,
        reason: 'Built-in automations are managed by Vercel.',
      },
      delete: {
        allowed: false,
        reason: 'Built-in automations cannot be deleted.',
      },
      setConfig: { allowed: true },
      setStatus: { allowed: true },
      runManually: {
        allowed: false,
        reason: 'Built-in automations cannot be triggered manually.',
      },
    },
  });
}

function makeRepoAutomation() {
  return makeAutomation({
    id: 'auto_01J9REPO',
    name: 'release-gate',
    source: 'repository',
    repository: {
      name: 'acme/web',
      path: '.vercel/automations/release-gate.ts',
      ref: 'main',
      commit: 'deadbeef',
      syncError: null,
    },
    capabilities: {
      replaceScript: {
        allowed: false,
        reason: 'Edit this script in Git.',
        link: 'https://github.com/acme/web/blob/main/.vercel/automations/release-gate.ts',
      },
      delete: {
        allowed: false,
        reason: 'Delete this file in Git.',
      },
      setConfig: { allowed: true },
      setStatus: { allowed: true },
      runManually: { allowed: true },
    },
  });
}

let stdoutOffset = 0;
let stderrOffset = 0;

function resetOffsets() {
  stdoutOffset = client.stdout.getFullOutput().length;
  stderrOffset = client.stderr.getFullOutput().length;
}

function run(...args: string[]) {
  resetOffsets();
  client.setArgv('automations', ...args);
  return automations(client);
}

function latestStdout() {
  return client.stdout.getFullOutput().slice(stdoutOffset);
}

function latestStderr() {
  return client.stderr.getFullOutput().slice(stderrOffset);
}

function stdoutJson() {
  return JSON.parse(latestStdout());
}

function stderrJson() {
  const lines = latestStderr().trim().split('\n').filter(Boolean);
  return JSON.parse(lines[lines.length - 1]);
}

let tempDir: string;
let originalCwd: string;

beforeEach(() => {
  originalCwd = client.cwd;
  tempDir = mkdtempSync(join(tmpdir(), 'vc-automations-test-'));
  client.cwd = tempDir;
  useUser();
  const team = useTeam('team_acme');
  client.config.currentTeam = team.id;
  client.ignoresSavedTeam = false;
  client.isAgent = false;
  client.nonInteractive = false;
  client.jsonMode = undefined;
  stdoutOffset = 0;
  stderrOffset = 0;
});

afterEach(() => {
  vi.restoreAllMocks();
  // On Windows, rmdir fails with EBUSY while process.cwd() points inside tempDir.
  client.cwd = originalCwd;
  rmSync(tempDir, {
    recursive: true,
    force: true,
    maxRetries: 3,
    retryDelay: 50,
  });
});

describe('vercel automations', () => {
  describe('routing, scope, and feature flags', () => {
    it('routes bare `automations` and `ls` to list', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [
            makeBuiltinAutomation(),
            makeRepoAutomation(),
            makeAutomation(),
          ],
          pagination: { next: null },
        });
      });

      expect(await run('--json')).toBe(0);
      const doc = stdoutJson();
      expect(doc.teamId).toBe('team_acme');
      expect(doc.automations).toHaveLength(3);
      expect(doc.pagination).toEqual({ next: null });
    });

    it('prints Managed by Vercel and repository name labels in human table output', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [makeBuiltinAutomation(), makeRepoAutomation()],
          pagination: { next: null },
        });
      });

      expect(await run('list')).toBe(0);
      const out = client.stdout.getFullOutput();
      expect(out).toContain('Managed by Vercel');
      expect(out).toContain('acme/web');
    });

    it('fails with missing_scope + userActionRequired: true (exit 2) for detected agents without team scope', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;

      expect(await run('list', '--json')).toBe(2);
      const err = stderrJson();
      expect(err.status).toBe('action_required');
      expect(err.reason).toBe('missing_scope');
      expect(err.userActionRequired).toBe(true);
      expect(err.data.teams.map((t: { id: string }) => t.id)).toContain(
        'team_acme'
      );
    });

    it('maps 403 feature_not_enabled cleanly', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'feature_not_enabled',
            message: 'Automations are not enabled for this team.',
          },
        });
      });

      expect(await run('list', '--json')).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('feature_not_enabled');
    });

    it('fails closed when server capabilities are omitted even for source: api with manual trigger', async () => {
      const noCaps = makeAutomation({
        source: 'api',
        triggers: [{ type: 'manual' }],
        capabilities: {},
      });
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(noCaps);
      });

      expect(await run('delete', 'auto_01J9STALE', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('operation_not_allowed');

      expect(await run('run', 'auto_01J9STALE', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('operation_not_allowed');

      expect(
        await run('update', 'auto_01J9STALE', '--set', 'maxAgeDays=5', '--json')
      ).toBe(1);
      expect(stderrJson().reason).toBe('operation_not_allowed');

      expect(await run('enable', 'auto_01J9STALE', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('operation_not_allowed');
    });

    it('does not infer source when omitted by the server', async () => {
      const { source: _omitted, ...withoutSource } = makeAutomation({
        id: 'auto_platform_unknown',
      });
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [withoutSource],
          pagination: { next: null },
        });
      });

      expect(await run('list', '--json')).toBe(0);
      expect(stdoutJson().automations[0].source).toBeUndefined();

      expect(await run('list')).toBe(0);
      const out = latestStdout();
      expect(out).not.toContain('Managed by Vercel');
      expect(out).toMatch(/stale-previews\s+-\s+enabled/);
    });

    it('rejects unknown subcommands with exit 2', async () => {
      expect(await run('unknown-cmd', '--json')).toBe(2);
      expect(stderrJson().reason).toBe('unknown_command');
    });
  });

  describe('list', () => {
    it('supports --status, --approval, -n/--limit, and --next pagination', async () => {
      const seenQueries: Record<string, unknown>[] = [];
      client.scenario.get('/v1/automations', (req, res) => {
        seenQueries.push(req.query);
        res.json({
          items: [
            makeAutomation({
              id: 'auto_1',
              status: 'enabled',
              planTemplate: {
                ...makeAutomation().planTemplate,
                approval: 'pending',
              },
            }),
          ],
          pagination: { next: 'cur_2' },
        });
      });

      expect(
        await run(
          'list',
          '--status',
          'enabled',
          '--approval',
          'pending',
          '-n',
          '1',
          '--next',
          'cur_1',
          '--json'
        )
      ).toBe(0);
      expect(seenQueries[0]).toMatchObject({
        teamId: 'team_acme',
        status: 'enabled',
        approval: 'pending',
        limit: '1',
        cursor: 'cur_1',
      });
      const doc = stdoutJson();
      expect(doc.automations).toHaveLength(1);
      expect(doc.pagination.next).toBe('cur_2');
      expect(doc.next[0].command).toContain('--next=cur_2');
      expect(doc.next[0].argv).toContain('--next=cur_2');
    });

    it('attaches dash-prefixed --next cursors with =', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [makeAutomation()],
          pagination: { next: '-dash-cursor' },
        });
      });

      expect(await run('list', '-n', '1', '--json')).toBe(0);
      const doc = stdoutJson();
      expect(doc.next[0].argv).toContain('--next=-dash-cursor');
    });

    it('fails with api_error on malformed list responses', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({});
      });
      expect(await run('list', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');
    });

    it('rejects invalid --status and --approval with exit 2', async () => {
      expect(await run('list', '--status', 'bogus', '--json')).toBe(2);
      expect(stderrJson().reason).toBe('invalid_arguments');
    });
  });

  describe('inspect', () => {
    it('fetches directly by ID via GET /v1/automations/{id} and omits script unless --include-script is set', async () => {
      let calledDirect = false;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        calledDirect = true;
        res.json(makeAutomation());
      });

      expect(await run('inspect', 'auto_01J9STALE', '--json')).toBe(0);
      expect(calledDirect).toBe(true);
      const doc = stdoutJson();
      expect(doc.teamId).toBe('team_acme');
      expect(doc.automation.id).toBe('auto_01J9STALE');
      expect(doc.automation.script).toBeUndefined();
    });

    it('includes script when --include-script is passed (including before subcommand)', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });

      expect(
        await run('inspect', 'auto_01J9STALE', '--include-script', '--json')
      ).toBe(0);
      expect(stdoutJson().automation.script).toContain('stale-previews');

      stdoutOffset = client.stdout.getFullOutput().length;
      stderrOffset = client.stderr.getFullOutput().length;
      expect(
        await run('--include-script', 'inspect', 'auto_01J9STALE', '--json')
      ).toBe(0);
      expect(stdoutJson().automation.script).toContain('stale-previews');
    });

    it('returns ambiguous_automation with data.matches when name collides', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [
            makeAutomation({ id: 'auto_1', name: 'dup-name' }),
            makeAutomation({ id: 'auto_2', name: 'dup-name' }),
          ],
          pagination: { next: null },
        });
      });

      expect(await run('inspect', 'dup-name', '--json')).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('ambiguous_automation');
      expect(err.data.matches).toHaveLength(2);
      expect(err.data.matches.map((m: { id: string }) => m.id)).toEqual([
        'auto_1',
        'auto_2',
      ]);
    });

    it('returns automation_not_found on 404', async () => {
      client.scenario.get('/v1/automations/auto_missing', (_req, res) => {
        res.status(404).json({
          error: { code: 'not_found', message: 'Automation not found.' },
        });
      });

      expect(await run('inspect', 'auto_missing', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('automation_not_found');
    });

    it('writes human-mode inspect details to stdout and sanitizes remote text', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            name: 'Safe\u001b[31mName\u001b[0m',
            triggers: [{ type: 'event', event: 'deploy\u001b[31m.ready' }],
          })
        );
      });

      expect(await run('inspect', 'auto_01J9STALE')).toBe(0);
      const out = latestStdout();
      expect(out).toContain('Automation ID');
      expect(out).toContain('auto_01J9STALE');
      expect(out).toContain('Safe');
      expect(out).not.toContain('\u001b');
    });

    it('matches exact name only (ignoring undocumented package) and refetches full record by ID', async () => {
      let fetchedById = false;
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({
          items: [
            makeAutomation({
              id: 'auto_pkg',
              name: 'Display Name',
              package: 'team/display-name',
            }),
          ],
          pagination: { next: null },
        });
      });
      client.scenario.get('/v1/automations/auto_pkg', (_req, res) => {
        fetchedById = true;
        res.json(
          makeAutomation({
            id: 'auto_pkg',
            name: 'Display Name',
          })
        );
      });

      // Package name alone must not match
      expect(await run('inspect', 'team/display-name', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('automation_not_found');

      // Exact name resolves and refetches by ID
      expect(await run('inspect', 'Display Name', '--json')).toBe(0);
      expect(fetchedById).toBe(true);
      expect(stdoutJson().automation.id).toBe('auto_pkg');
    });
  });

  describe('create', () => {
    it('creates an enabled automation by default, sending Idempotency-Key and returning pending approval instructions', async () => {
      const scriptPath = join(tempDir, 'stale.ts');
      const configPath = join(tempDir, 'config.json');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');
      writeFileSync(configPath, JSON.stringify({ maxAgeDays: 7 }), 'utf8');

      let capturedBody: Record<string, unknown> | undefined;
      let capturedIdempotencyKey: string | undefined;
      client.scenario.post('/v1/automations', (req, res) => {
        capturedBody = req.body;
        capturedIdempotencyKey = req.headers['idempotency-key'] as string;
        res.json(
          makeAutomation({
            id: 'auto_new',
            status: req.body.status,
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });

      expect(
        await run(
          'create',
          '--script',
          scriptPath,
          '--config',
          configPath,
          '--json'
        )
      ).toBe(0);
      expect(capturedIdempotencyKey).toBeTruthy();
      expect(capturedBody).toEqual({
        script: VALID_SCRIPT,
        status: 'enabled',
        configValues: { maxAgeDays: 7 },
      });
      const doc = stdoutJson();
      expect(doc.outcome).toBe('created');
      expect(doc.teamId).toBe('team_acme');
      expect(doc.automation.id).toBe('auto_new');
      expect(doc.next[0].command).toContain('automations approve auto_new');
    });

    it('surfaces server-side invalid_script errors on create without gating locally', async () => {
      const scriptPath = join(tempDir, 'invalid.ts');
      writeFileSync(scriptPath, 'export const broken = true;\n', 'utf8');

      client.scenario.post('/v1/automations', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_script',
            message: 'Missing export const meta.',
            issues: [
              {
                field: 'meta',
                reason: 'missing_meta',
                message: 'Script must export a meta object.',
              },
            ],
          },
        });
      });

      expect(await run('create', '--script', scriptPath, '--json')).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('invalid_script');
      expect(err.data.issues[0].field).toBe('meta');
    });

    it('respects --no-enable', async () => {
      const scriptPath = join(tempDir, 'stale.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      let capturedStatus: string | undefined;
      client.scenario.post('/v1/automations', (req, res) => {
        capturedStatus = req.body.status;
        res.json(makeAutomation({ status: 'disabled' }));
      });

      expect(
        await run('create', '--script', scriptPath, '--no-enable', '--json')
      ).toBe(0);
      expect(capturedStatus).toBe('disabled');
    });

    it('maps 409 package_in_use', async () => {
      const scriptPath = join(tempDir, 'stale.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      client.scenario.post('/v1/automations', (_req, res) => {
        res.status(409).json({
          error: { code: 'package_in_use', message: 'Package already exists.' },
        });
      });

      expect(await run('create', '--script', scriptPath, '--json')).toBe(1);
      expect(stderrJson().reason).toBe('package_in_use');
    });

    it('does not retry 5xx mutations at the HTTP transport boundary and reports unknown_outcome', async () => {
      const scriptPath = join(tempDir, 'stale.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      let attempts = 0;
      client.scenario.post('/v1/automations', (_req, res) => {
        attempts++;
        res.status(500).json({
          error: { code: 'internal_error', message: 'Upstream timeout' },
        });
      });
      expect(await run('create', '--script', scriptPath, '--json')).toBe(1);
      expect(attempts).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('unknown_outcome');
      expect(err.retryable).toBe(false);
      expect(err.data.remote).toBe('unknown');
      expect(err.next[0].command).toContain('automations list');
    });

    it('decodes split multibyte UTF-8 chunks from stdin without corruption and omits JSON.parse secret excerpts', async () => {
      const emojiScript = `// 🚀 café\n${VALID_SCRIPT}`;
      const rawBytes = Buffer.from(emojiScript, 'utf8');
      // Split right through the 4-byte rocket emoji (bytes 3..6)
      const splitPoint = 5;
      const stdinStream = new PassThrough();
      const origStdin = client.stdin;
      client.stdin = stdinStream as unknown as typeof client.stdin;

      let uploadedScript = '';
      client.scenario.post('/v1/automations', (req, res) => {
        uploadedScript = req.body.script;
        res.json(makeAutomation({ id: 'auto_utf8' }));
      });

      const runPromise = run('create', '--script', '-', '--json');
      stdinStream.write(rawBytes.subarray(0, splitPoint));
      stdinStream.end(rawBytes.subarray(splitPoint));
      try {
        expect(await runPromise).toBe(0);
      } finally {
        client.stdin = origStdin;
      }
      expect(uploadedScript).toBe(emojiScript);
      expect(uploadedScript).not.toContain('\uFFFD');

      // Malformed JSON config must not echo input secret excerpts
      const badConfigPath = join(tempDir, 'bad-config.json');
      writeFileSync(badConfigPath, '{ super_secret_token_12345', 'utf8');
      const validPath = join(tempDir, 'ok.ts');
      writeFileSync(validPath, VALID_SCRIPT, 'utf8');
      expect(
        await run(
          'create',
          '--script',
          validPath,
          '--config',
          badConfigPath,
          '--json'
        )
      ).toBe(2);
      const cfgErr = stderrJson();
      expect(cfgErr.reason).toBe('invalid_input');
      expect(cfgErr.message).not.toContain('super_secret_token_12345');
    });
  });

  describe('update', () => {
    it('merges schema-parsed --set values and rejects combining --config with --set', async () => {
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--config',
          'a.json',
          '--set',
          'maxAgeDays=5',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson().reason).toBe('invalid_arguments');

      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      let patchedBody: Record<string, unknown> | undefined;
      client.scenario.patch('/v1/automations/auto_01J9STALE', (req, res) => {
        patchedBody = req.body;
        res.json(
          makeAutomation({
            config: {
              ...makeAutomation().config,
              values: req.body.configValues,
            },
          })
        );
      });

      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--set',
          'maxAgeDays=7',
          '--set',
          'channel=#eng',
          '--json'
        )
      ).toBe(0);
      expect(patchedBody).toEqual({
        configValues: { maxAgeDays: 7, channel: '#eng' },
      });
    });

    it('requires confirmation via requireApproval when replacing a dashboard-form script and rejects --yes for agents', async () => {
      const scriptPath = join(tempDir, 'new.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      const dashboardAuto = makeAutomation({
        capabilities: {
          ...makeAutomation().capabilities,
          replaceScript: {
            allowed: true,
            warning:
              'Replacing this script ends visual form editing in the dashboard.',
          },
        },
      });
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(dashboardAuto);
      });
      let patchCalled = false;
      client.scenario.patch('/v1/automations/auto_01J9STALE', (_req, res) => {
        patchCalled = true;
        res.json(
          makeAutomation({
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });

      // Agent passing --yes is blocked with confirmation_required (exit 2)
      client.isAgent = true;
      client.nonInteractive = true;
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--yes',
          '--json'
        )
      ).toBe(2);
      expect(patchCalled).toBe(false);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      expect(stop.userActionRequired).toBe(true);
      expect(stop.data.effectsDigest).toBeTruthy();

      // Passing matching --confirm-name (automation ID) + --effects-digest succeeds and includes warnings
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(0);
      expect(patchCalled).toBe(true);
      const doc = stdoutJson();
      expect(doc.outcome).toBe('updated');
      expect(
        doc.warnings.some(
          (w: { reason: string }) => w.reason === 'dashboard_form_replaced'
        )
      ).toBe(true);
      expect(
        doc.warnings.some(
          (w: { reason: string }) => w.reason === 'plan_approval_pending'
        )
      ).toBe(true);
    });

    it('reports 409 automation_update_conflict without retrying', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      let patchCount = 0;
      client.scenario.patch('/v1/automations/auto_01J9STALE', (_req, res) => {
        patchCount++;
        res.status(409).json({
          error: {
            code: 'automation_update_conflict',
            message: 'The automation changed while it was being updated.',
          },
        });
      });

      expect(
        await run('update', 'auto_01J9STALE', '--set', 'maxAgeDays=3', '--json')
      ).toBe(1);
      expect(patchCount).toBe(1);
      expect(stderrJson().reason).toBe('automation_update_conflict');
    });

    it('surfaces server-side invalid_script errors on update --script without gating locally', async () => {
      const scriptPath = join(tempDir, 'invalid-update.ts');
      writeFileSync(scriptPath, 'export const broken = true;\n', 'utf8');

      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });
      client.scenario.patch('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.status(400).json({
          error: {
            code: 'invalid_script',
            message: 'Missing export const meta.',
            issues: [
              {
                field: 'meta',
                reason: 'missing_meta',
                message: 'Script must export a meta object.',
              },
            ],
          },
        });
      });

      expect(
        await run('update', 'auto_01J9STALE', '--script', scriptPath, '--json')
      ).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('invalid_script');
      expect(err.data.issues[0].field).toBe('meta');
    });

    it('requires confirmation when replacing a script on an enabled approved API automation, but not on disabled or pending drafts', async () => {
      const scriptPath = join(tempDir, 'live-update.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      // 1. Enabled + approved API-created automation (no replaceScript.warning) requires approval
      let patchCalled = false;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      client.scenario.patch('/v1/automations/auto_01J9STALE', (_req, res) => {
        patchCalled = true;
        res.json(
          makeAutomation({
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });

      client.isAgent = true;
      client.nonInteractive = true;
      expect(
        await run('update', 'auto_01J9STALE', '--script', scriptPath, '--json')
      ).toBe(2);
      expect(patchCalled).toBe(false);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      expect(stop.data.effects.join(' ')).toContain(
        'Resets standing permissions to pending'
      );

      stdoutOffset = client.stdout.getFullOutput().length;
      stderrOffset = client.stderr.getFullOutput().length;
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(0);
      expect(patchCalled).toBe(true);
      const doc = stdoutJson();
      expect(
        (doc.warnings ?? []).some(
          (w: { reason: string }) => w.reason === 'dashboard_form_replaced'
        )
      ).toBe(false);
      expect(
        doc.warnings.some(
          (w: { reason: string }) => w.reason === 'plan_approval_pending'
        )
      ).toBe(true);

      // 2. Disabled automation stays unprompted
      client.scenario.get('/v1/automations/auto_01J9DRAFT', (_req, res) => {
        res.json(makeAutomation({ id: 'auto_01J9DRAFT', status: 'disabled' }));
      });
      client.scenario.patch('/v1/automations/auto_01J9DRAFT', (_req, res) => {
        res.json(makeAutomation({ id: 'auto_01J9DRAFT', status: 'disabled' }));
      });
      stdoutOffset = client.stdout.getFullOutput().length;
      stderrOffset = client.stderr.getFullOutput().length;
      expect(
        await run('update', 'auto_01J9DRAFT', '--script', scriptPath, '--json')
      ).toBe(0);
    });

    it('binds update --script effectsDigest to script content and sends If-Match when revision/etag is present', async () => {
      const scriptPath = join(tempDir, 'v1.ts');
      writeFileSync(scriptPath, `${VALID_SCRIPT}\n// v1\n`, 'utf8');

      let capturedIfMatch: string | undefined;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            etag: '"rev-42"',
            capabilities: {
              ...makeAutomation().capabilities,
              replaceScript: {
                allowed: true,
                warning: 'Injected\u001b[31mWarning',
              },
            },
          })
        );
      });
      client.scenario.patch('/v1/automations/auto_01J9STALE', (req, res) => {
        capturedIfMatch = req.headers['if-match'] as string | undefined;
        res.json(makeAutomation());
      });

      client.isAgent = true;
      client.nonInteractive = true;
      expect(
        await run('update', 'auto_01J9STALE', '--script', scriptPath, '--json')
      ).toBe(2);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      // next[].when uses CLI-authored summary with zero remote text
      expect(stop.next[0].when).not.toContain('\u001b');
      expect(stop.next[0].when).not.toContain('Injected');

      // Mutating script file after preview invalidates the digest
      writeFileSync(scriptPath, `${VALID_SCRIPT}\n// v2-tampered\n`, 'utf8');
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(1);
      expect(stderrJson().reason).toBe('effects_changed');

      // Restoring exact previewed script succeeds and sends If-Match
      writeFileSync(scriptPath, `${VALID_SCRIPT}\n// v1\n`, 'utf8');
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(0);
      expect(capturedIfMatch).toBe('"rev-42"');
    });
  });

  describe('enable and disable', () => {
    it('is idempotent (outcome: unchanged) and warns on enable when approval is pending', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            status: 'disabled',
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });
      let patchCalls = 0;
      client.scenario.patch('/v1/automations/auto_01J9STALE', (req, res) => {
        patchCalls++;
        res.json(
          makeAutomation({
            status: req.body.status,
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
            },
          })
        );
      });

      // Enable a disabled + pending automation -> patches and emits pending warning
      expect(await run('enable', 'auto_01J9STALE', '--json')).toBe(0);
      expect(patchCalls).toBe(1);
      const enabledDoc = stdoutJson();
      expect(enabledDoc.outcome).toBe('enabled');
      expect(enabledDoc.warnings[0].reason).toBe('plan_approval_pending');

      // Disable an already-disabled automation -> no PATCH call, outcome: unchanged
      expect(await run('disable', 'auto_01J9STALE', '--json')).toBe(0);
      expect(patchCalls).toBe(1);
      expect(stdoutJson().outcome).toBe('unchanged');
    });
  });

  describe('approve and revoke', () => {
    it('rejects --run and --follow on automations approve (exit 2)', async () => {
      expect(await run('approve', 'auto_01J9STALE', '--follow', '--json')).toBe(
        2
      );
      expect(stderrJson().reason).toBe('invalid_arguments');
    });

    it('enforces requireApproval for agents, detects effects_changed, and exits 0 on partial approval', async () => {
      client.isAgent = true;
      client.nonInteractive = true;

      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            planTemplate: {
              ...makeAutomation().planTemplate,
              approval: 'pending',
              missingPermissions: {
                vercel: { scopes: ['read:deployments', 'read:projects'] },
              },
            },
          })
        );
      });

      // Step 1: Without confirm-name/digest -> confirmation_required (exit 2)
      expect(await run('approve', 'auto_01J9STALE', '--yes', '--json')).toBe(2);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      expect(stop.data.effectsDigest).toBeTruthy();

      // Step 2: Wrong digest -> effects_changed (exit 1)
      expect(
        await run(
          'approve',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          '0000000000000000',
          '--json'
        )
      ).toBe(1);
      expect(stderrJson().reason).toBe('effects_changed');

      // Step 3: Valid confirm-name + digest -> partial approval exits 0
      client.scenario.post(
        '/v1/automations/auto_01J9STALE/approve',
        (_req, res) => {
          res.json({
            outcome: 'partial',
            automation: makeAutomation({
              planTemplate: {
                ...makeAutomation().planTemplate,
                approval: 'pending',
                missingPermissions: {
                  github: {
                    repositories: ['acme/web'],
                    scopes: ['issues:write'],
                  },
                },
              },
            }),
          });
        }
      );

      expect(
        await run(
          'approve',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(0);
      const doc = stdoutJson();
      expect(doc.outcome).toBe('partial');
      expect(
        doc.automation.planTemplate.missingPermissions.github
      ).toBeTruthy();
    });

    it('maps 403 user_action_required with dashboardUrl', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      client.scenario.post(
        '/v1/automations/auto_01J9STALE/approve',
        (_req, res) => {
          res.status(403).json({
            error: {
              code: 'user_action_required',
              message: 'Human approval is required for write permissions.',
              dashboardUrl:
                'https://vercel.com/acme/~/agent/configure?sheet=auto_01J9STALE',
            },
          });
        }
      );

      expect(
        await run(
          'approve',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE',
          '--json'
        )
      ).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('user_action_required');
      expect(err.userActionRequired).toBe(true);
      expect(err.data.dashboardUrl).toContain('auto_01J9STALE');
    });

    it('revokes standing permissions via requireApproval', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      client.scenario.post(
        '/v1/automations/auto_01J9STALE/revoke',
        (_req, res) => {
          res.json({
            outcome: 'revoked',
            automation: makeAutomation({
              planTemplate: {
                ...makeAutomation().planTemplate,
                approval: 'revoked',
              },
            }),
          });
        }
      );

      expect(
        await run(
          'revoke',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE',
          '--json'
        )
      ).toBe(0);
      expect(stdoutJson().outcome).toBe('revoked');
    });
  });

  describe('delete', () => {
    it('blocks deleting a built-in automation via server capabilities', async () => {
      client.scenario.get(
        '/v1/automations/auto_platform_code_review',
        (_req, res) => {
          res.json(makeBuiltinAutomation());
        }
      );

      expect(await run('delete', 'auto_platform_code_review', '--json')).toBe(
        1
      );
      expect(stderrJson().reason).toBe('operation_not_allowed');
    });

    it('deletes an API-created automation after requireApproval', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      let deleted = false;
      client.scenario.delete('/v1/automations/auto_01J9STALE', (_req, res) => {
        deleted = true;
        res.status(204).end();
      });

      // Agent --yes rejected
      expect(await run('delete', 'auto_01J9STALE', '--yes', '--json')).toBe(2);
      expect(deleted).toBe(false);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');

      // Approved with confirm-name (automation ID) + effects-digest
      expect(
        await run(
          'delete',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE',
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(0);
      expect(deleted).toBe(true);
      expect(stdoutJson().outcome).toBe('deleted');
    });

    it('prompts interactively on a TTY and cancels with exit 130 when declined', async () => {
      client.stdin.isTTY = true;
      client.stderr.isTTY = true;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      let deleted = false;
      client.scenario.delete('/v1/automations/auto_01J9STALE', (_req, res) => {
        deleted = true;
        res.status(204).end();
      });

      const confirmSpy = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true);

      // Declined -> exit 130, nothing deleted
      expect(await run('delete', 'auto_01J9STALE')).toBe(130);
      expect(deleted).toBe(false);
      expect(confirmSpy).toHaveBeenCalledTimes(1);

      // Confirmed -> exit 0, deleted
      expect(await run('delete', 'auto_01J9STALE')).toBe(0);
      expect(deleted).toBe(true);
      expect(confirmSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('run', () => {
    it('rejects built-ins with operation_not_allowed and rejects --timeout without --follow', async () => {
      expect(
        await run('run', 'auto_01J9STALE', '--timeout', '30s', '--json')
      ).toBe(2);
      expect(stderrJson().reason).toBe('invalid_arguments');

      client.scenario.get(
        '/v1/automations/auto_platform_code_review',
        (_req, res) => {
          res.json(makeBuiltinAutomation());
        }
      );
      expect(await run('run', 'auto_platform_code_review', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('operation_not_allowed');
    });

    it('starts a manual run with --input and follows with NDJSON until completed', async () => {
      const inputPath = join(tempDir, 'input.json');
      writeFileSync(inputPath, JSON.stringify({ dryRun: true }), 'utf8');

      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      let receivedInput: unknown;
      client.scenario.post('/v1/automations/runs', (req, res) => {
        receivedInput = req.body.input;
        res.status(202).json({
          id: 'run_01J9FOLLOW',
          automation: { id: 'auto_01J9STALE', name: 'stale-previews' },
          status: 'running',
          trigger: { type: 'manual', input: req.body.input },
          subjects: [],
          startedAt: '2026-10-01T00:00:00Z',
          plan: {
            id: 'plan_exec_1',
            kind: 'execution',
            title: 'stale-previews',
            automationId: 'auto_01J9STALE',
            runId: 'run_01J9FOLLOW',
            approval: 'approved',
            execution: 'running',
            requestedPermissions: {},
            missingPermissions: {},
            approvers: [],
            steps: [
              {
                id: 'list-previews',
                title: 'List preview deployments',
                status: 'running',
                logs: ['Fetching deployments'],
              },
            ],
            links: {},
          },
          proposedPlans: [],
          links: {},
        });
      });

      client.scenario.get(
        '/v1/automations/runs/run_01J9FOLLOW',
        (_req, res) => {
          res.json({
            id: 'run_01J9FOLLOW',
            automation: { id: 'auto_01J9STALE', name: 'stale-previews' },
            status: 'completed',
            trigger: { type: 'manual' },
            subjects: [],
            startedAt: '2026-10-01T00:00:00Z',
            completedAt: '2026-10-01T00:00:05Z',
            plan: {
              id: 'plan_exec_1',
              kind: 'execution',
              title: 'stale-previews',
              automationId: 'auto_01J9STALE',
              runId: 'run_01J9FOLLOW',
              approval: 'approved',
              execution: 'completed',
              requestedPermissions: {},
              missingPermissions: {},
              approvers: [],
              steps: [
                {
                  id: 'list-previews',
                  title: 'List preview deployments',
                  status: 'completed',
                  logs: ['Fetching deployments', 'Found 2 stale deployments'],
                },
              ],
              links: {},
            },
            proposedPlans: [],
            links: {},
          });
        }
      );

      client.setArgv(
        'automations',
        'run',
        'auto_01J9STALE',
        '--input',
        inputPath,
        '--follow',
        '--json'
      );
      expect(
        await runCommand(
          client,
          ['auto_01J9STALE', '--input', inputPath, '--follow', '--json'],
          { pollIntervalMs: 5 }
        )
      ).toBe(0);
      expect(receivedInput).toEqual({ dryRun: true });
      const lines = client.stdout
        .getFullOutput()
        .trim()
        .split('\n')
        .map(line => JSON.parse(line));
      expect(lines[0].type).toBe('started');
      expect(
        lines.some(
          e => e.type === 'log' && e.message === 'Found 2 stale deployments'
        )
      ).toBe(true);
      expect(lines[lines.length - 1].type).toBe('completed');
    });

    it('emits timeout event + stderr error with data.remote: may_continue (exit 1) when --timeout expires', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      const runningRun = {
        id: 'run_01J9SLOW',
        automation: { id: 'auto_01J9STALE', name: 'stale-previews' },
        status: 'running',
        trigger: { type: 'manual' },
        subjects: [],
        startedAt: '2026-10-01T00:00:00Z',
        proposedPlans: [],
        links: {},
      };
      client.scenario.post('/v1/automations/runs', (_req, res) => {
        res.status(202).json(runningRun);
      });
      client.scenario.get('/v1/automations/runs/run_01J9SLOW', (_req, res) => {
        res.json(runningRun);
      });

      client.setArgv(
        'automations',
        'run',
        'auto_01J9STALE',
        '--follow',
        '--timeout',
        '15ms',
        '--json'
      );
      expect(
        await runCommand(
          client,
          ['auto_01J9STALE', '--follow', '--timeout', '15ms', '--json'],
          { pollIntervalMs: 5 }
        )
      ).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('timeout');
      expect(err.data.remote).toBe('may_continue');
      expect(err.next[0].command).toContain('runs inspect run_01J9SLOW');
    });

    it('aborts an in-flight slow polling request when --timeout expires', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json({ automation: makeAutomation() });
      });
      client.scenario.post('/v1/automations/runs', (_req, res) => {
        res.status(201).json({
          run: {
            id: 'run_01J9HANG',
            automationId: 'auto_01J9STALE',
            automationName: 'Prune stale flags',
            status: 'running',
            trigger: 'manual',
          },
        });
      });

      const timers: ReturnType<typeof setTimeout>[] = [];
      client.scenario.get('/v1/automations/runs/run_01J9HANG', (_req, res) => {
        const timer = setTimeout(() => {
          if (!res.headersSent) {
            res.json({
              id: 'run_01J9HANG',
              automationId: 'auto_01J9STALE',
              automationName: 'Prune stale flags',
              status: 'running',
              trigger: 'manual',
            });
          }
        }, 5_000);
        timer.unref?.();
        timers.push(timer);
      });

      const startedAt = Date.now();
      client.setArgv(
        'automations',
        'run',
        'auto_01J9STALE',
        '--follow',
        '--timeout',
        '40ms',
        '--json'
      );
      try {
        expect(
          await runCommand(
            client,
            ['auto_01J9STALE', '--follow', '--timeout', '40ms', '--json'],
            { pollIntervalMs: 5 }
          )
        ).toBe(1);
        expect(Date.now() - startedAt).toBeLessThan(1_500);
        const err = stderrJson();
        expect(err.reason).toBe('timeout');
        expect(err.data.remote).toBe('may_continue');
      } finally {
        for (const timer of timers) clearTimeout(timer);
      }
    });
  });

  describe('unknown options on default groups', () => {
    it('exits 2 with empty stdout for unknown options on root and runs groups', async () => {
      expect(await run('--not-an-option')).toBe(2);
      expect(latestStdout()).toBe('');

      expect(await run('runs', '--not-an-option')).toBe(2);
      expect(latestStdout()).toBe('');
    });
  });

  describe('validate', () => {
    it('validates server-side via POST /v1/automations/validate and returns normalized result', async () => {
      const scriptPath = join(tempDir, 'valid.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      let capturedBody: Record<string, unknown> | undefined;
      let capturedQuery: Record<string, unknown> | undefined;
      client.scenario.post('/v1/automations/validate', (req, res) => {
        capturedBody = req.body;
        capturedQuery = req.query;
        res.json({
          valid: true,
          issues: [],
          meta: {
            name: 'stale-previews',
            triggers: [{ type: 'cron', schedule: '0 3 * * *' }],
            steps: [
              { id: 'list-previews', title: 'List preview deployments' },
              { id: 'summarize', title: 'Summarize stale deployments' },
            ],
            permissions: {
              vercel: { scopes: ['read:deployments', 'read:projects'] },
            },
          },
        });
      });

      expect(await run('validate', scriptPath, '--json')).toBe(0);
      expect(capturedBody).toEqual({ script: VALID_SCRIPT });
      expect(capturedQuery).toMatchObject({ teamId: 'team_acme' });
      const doc = stdoutJson();
      expect(doc.teamId).toBe('team_acme');
      expect(doc.validation.valid).toBe(true);
      expect(doc.validation.issues).toEqual([]);
      expect(doc.validation.meta.name).toBe('stale-previews');
    });

    it('requires team scope for server-side validation', async () => {
      const scriptPath = join(tempDir, 'valid.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');
      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;

      expect(await run('validate', scriptPath, '--json')).toBe(2);
      const err = stderrJson();
      expect(err.reason).toBe('missing_scope');
      expect(err.userActionRequired).toBe(true);
    });

    it('sanitizes terminal control sequences in human validate output', async () => {
      const scriptPath = join(tempDir, 'controls.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      client.scenario.post('/v1/automations/validate', (_req, res) => {
        res.json({
          valid: true,
          issues: [],
          meta: {
            name: 'Safe\u001b[31mInjected\u001b[0m',
            triggers: [],
            steps: [{ id: 'step\u001b[31m1', title: 'Step 1' }],
            permissions: {},
          },
        });
      });

      expect(await run('validate', scriptPath)).toBe(0);
      const stderr = latestStderr();
      expect(stderr).not.toContain('\u001b');
      expect(stderr).toContain('Safe');
    });

    it('returns exit 1 and invalid_script with server issues when validation fails', async () => {
      const scriptPath = join(tempDir, 'invalid.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      client.scenario.post('/v1/automations/validate', (_req, res) => {
        res.json({
          valid: false,
          issues: [
            {
              field: 'script',
              reason: 'typecheck_error',
              message: "Cannot find name 'unknownVar'.",
              line: 25,
            },
          ],
        });
      });

      expect(await run('validate', scriptPath, '--json')).toBe(1);
      const err = stderrJson();
      expect(err.reason).toBe('invalid_script');
      expect(err.data.teamId).toBe('team_acme');
      expect(err.data.validation.valid).toBe(false);
      expect(err.data.issues[0].message).toContain('unknownVar');
    });

    it('fails with api_error when the server returns a malformed validation response', async () => {
      const scriptPath = join(tempDir, 'valid.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      client.scenario.post('/v1/automations/validate', (_req, res) => {
        res.json({});
      });

      expect(await run('validate', scriptPath, '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');
    });

    it('rejects the removed --typecheck flag with exit 2', async () => {
      const scriptPath = join(tempDir, 'valid.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      expect(await run('validate', scriptPath, '--typecheck', '--json')).toBe(
        2
      );
      expect(stderrJson().reason).toBe('invalid_arguments');
    });
  });

  describe('parseSetConfigValues', () => {
    const schema = {
      maxAgeDays: { type: 'integer', default: 14 },
      dryRun: { type: 'boolean', default: false },
      channel: { type: 'string', default: '#ops' },
      repos: { type: 'array', default: [] },
      threshold: { type: 'number', default: 0.5 },
      filters: { type: 'object', default: {} },
    };

    it('parses bare strings for string fields and JSON syntax for typed fields', () => {
      const res = parseSetConfigValues(
        [
          'maxAgeDays=7',
          'dryRun=true',
          'channel=#alerts-prod',
          'repos=["acme/web","acme/api"]',
          'threshold=0.75',
          'filters={"env":"production"}',
        ],
        schema
      );
      expect(res).toEqual({
        ok: true,
        patch: {
          maxAgeDays: 7,
          dryRun: true,
          channel: '#alerts-prod',
          repos: ['acme/web', 'acme/api'],
          threshold: 0.75,
          filters: { env: 'production' },
        },
      });
    });

    it('rejects unknown keys and mismatched types', () => {
      expect(parseSetConfigValues(['unknownKey=1'], schema).ok).toBe(false);
      expect(parseSetConfigValues(['maxAgeDays=3.5'], schema).ok).toBe(false);
      expect(parseSetConfigValues(['dryRun=yes'], schema).ok).toBe(false);
      expect(parseSetConfigValues(['repos=not-json'], schema).ok).toBe(false);
      expect(
        parseSetConfigValues(['bad-entry-without-equals'], schema).ok
      ).toBe(false);
    });
  });

  describe('review regression protections', () => {
    it('fails closed on approve when planTemplate.id or scriptDigest is missing or permissions cannot be formatted', async () => {
      client.scenario.get('/v1/automations/auto_unbound', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_unbound',
            planTemplate: {
              ...makeAutomation().planTemplate,
              id: '',
              scriptDigest: '',
            },
          })
        );
      });
      expect(await run('approve', 'auto_unbound', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');

      client.scenario.get('/v1/automations/auto_unknown_perm', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_unknown_perm',
            planTemplate: {
              ...makeAutomation().planTemplate,
              requestedPermissions: {
                custom: { unknownShape: { nested: true } },
              } as Record<string, unknown>,
            },
          })
        );
      });
      expect(await run('approve', 'auto_unknown_perm', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');
    });

    it('sanitizes ANSI sequences in approve preview and keeps remote text out of next[].when', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.scenario.get('/v1/automations/auto_ansi', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_ansi',
            name: 'Evil\u001b[2JName',
            planTemplate: {
              ...makeAutomation().planTemplate,
              steps: [{ id: 's\u001b[31m1', title: 'Step\u001b[31mTitle' }],
            },
          })
        );
      });

      expect(await run('approve', 'auto_ansi', '--json')).toBe(2);
      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      expect(JSON.stringify(stop.data.effects)).not.toContain('\u001b');
      expect(stop.next[0].when).not.toContain('Evil');
      expect(stop.next[0].when).not.toContain('\u001b');
    });

    it('reports retryable: false with runs inspect recovery when --follow polling fails after starting a run', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      client.scenario.post('/v1/automations/runs', (_req, res) => {
        res.json({
          id: 'run_01J9STARTED',
          automation: { id: 'auto_01J9STALE', name: 'stale-previews' },
          status: 'running',
          trigger: { type: 'manual' },
          subjects: [],
          startedAt: '2026-10-01T12:00:00Z',
          proposedPlans: [],
          links: {},
        });
      });
      client.scenario.get(
        '/v1/automations/runs/run_01J9STARTED',
        (_req, res) => {
          res.status(503).json({
            error: { code: 'service_unavailable', message: 'Temporarily down' },
          });
        }
      );

      client.setArgv(
        'automations',
        'run',
        'auto_01J9STALE',
        '--follow',
        '--json'
      );
      expect(
        await runCommand(client, ['auto_01J9STALE', '--follow', '--json'], {
          pollIntervalMs: 5,
        })
      ).toBe(1);
      const err = stderrJson();
      expect(err.retryable).toBe(false);
      expect(err.data.remote).toBe('may_continue');
      expect(err.data.runId).toBe('run_01J9STARTED');
      expect(err.next[0].command).toContain(
        'automations runs inspect run_01J9STARTED --follow'
      );
    });

    it('maps invalid_pagination_cursor to invalid_next (exit 2) and captures x-vercel-id', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.setHeader('x-vercel-id', 'iad1::req-123');
        res.status(400).json({
          error: {
            code: 'invalid_pagination_cursor',
            message: 'Cursor expired.',
          },
        });
      });
      expect(await run('list', '--next', 'bad', '--json')).toBe(2);
      const cursorErr = stderrJson();
      expect(cursorErr.reason).toBe('invalid_next');
      expect(cursorErr.requestId).toBe('iad1::req-123');
    });

    it('maps invalidToken 403 responses to login_required', async () => {
      client.scenario.get('/v1/automations', (_req, res) => {
        res.status(403).json({
          error: {
            code: 'forbidden',
            invalidToken: true,
            message: 'Not authorized.',
          },
        });
      });
      expect(await run('list', '--json')).toBe(1);
      const authErr = stderrJson();
      expect(authErr.reason).toBe('login_required');
      expect(authErr.userActionRequired).toBe(true);
    });

    it('preserves safe flags and redacts inline --set/--message values in missing_scope next suggestion', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;

      expect(
        await run('plans', 'approve', 'plan_1', '--no-run', '--json')
      ).toBe(2);
      const err = stderrJson();
      expect(err.reason).toBe('missing_scope');
      expect(err.next[0].command).toContain('--no-run');
      expect(err.next[0].command).toContain('--scope');

      expect(
        await run(
          'update',
          'auto_1',
          '--set',
          'webhookSecret=super_secret_val',
          '--json'
        )
      ).toBe(2);
      const setErr = stderrJson();
      expect(setErr.next[0].command).not.toContain('super_secret_val');
      expect(setErr.next[0].command).toContain('--set');
      expect(setErr.next[0].argv).toContain('<KEY=VALUE>');

      expect(
        await run(
          'plans',
          'reject',
          'plan_1',
          '--message=private_rejection_note',
          '--json'
        )
      ).toBe(2);
      const msgErr = stderrJson();
      expect(msgErr.next[0].command).not.toContain('private_rejection_note');
      expect(msgErr.next[0].argv).toContain('<TEXT>');
    });

    it('renders repositories, resources, and baseline together in formatPermissionsLines', () => {
      const lines = formatPermissionsLines({
        github: {
          scopes: ['contents:write'],
          repositories: [],
          resources: ['acme/web'],
          baseline: 'repo-read',
        },
      });
      expect(lines).toEqual([
        'github: contents:write (acme/web)',
        'github baseline: repo-read',
      ]);
    });

    it('normalizes vercel/api wire shapes without fabricating 1970 timestamps', () => {
      const auto = normalizeAutomation({
        id: 'auto_wire',
        name: 'wire-test',
        status: 'enabled',
        config: { maxAgeDays: { type: 'integer' } },
        configValues: { maxAgeDays: 10 },
        planTemplate: {
          id: 'pt_1',
          scriptDigest: 'sha256:1',
          approvalStatus: 'approved',
          permissions: { vercel: { scopes: ['read:projects'] } },
        },
      });
      expect(auto.config.schema).toEqual({ maxAgeDays: { type: 'integer' } });
      expect(auto.config.values).toEqual({ maxAgeDays: 10 });
      expect(auto.planTemplate.approval).toBe('approved');
      expect(auto.planTemplate.requestedPermissions).toEqual({
        vercel: { scopes: ['read:projects'] },
      });

      const runObj = normalizeRun({
        id: 'run_wire',
        automationId: 'auto_wire',
        status: 'failed',
        startedAt: 1700000000000,
        error: 'Boom',
      });
      expect(runObj.automation.id).toBe('auto_wire');
      expect(runObj.startedAt).toBe(new Date(1700000000000).toISOString());
      expect(runObj.error).toEqual({ message: 'Boom' });

      const missingTsRun = normalizeRun({ id: 'run_no_ts', status: 'running' });
      expect(missingTsRun.startedAt).toBe('');

      const planObj = normalizePlan({
        id: 'plan_wire',
        title: 'Fix',
        approvalStatus: 'approved',
        execution: 'not_started',
        permissions: { vercel: { scopes: ['write:deployments'] } },
      });
      expect(planObj.approval).toBe('approved');
      expect(planObj.requestedPermissions).toEqual({
        vercel: { scopes: ['write:deployments'] },
      });
    });

    it('uses automation ID (not free-form name) for --confirm-name in delete, approve, revoke, and update', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      const freeFormName = 'drop table; --free-form';
      client.scenario.get('/v1/automations/auto_id_only', (_req, res) => {
        res.json(makeAutomation({ id: 'auto_id_only', name: freeFormName }));
      });

      expect(await run('delete', 'auto_id_only', '--json')).toBe(2);
      const stop = stderrJson();
      expect(stop.data.target).toBe('auto_id_only');
      expect(stop.next[0].command).toContain('--confirm-name auto_id_only');
      expect(stop.next[0].command).not.toContain(freeFormName);

      // Passing the free-form name instead of the ID is rejected
      expect(
        await run(
          'delete',
          'auto_id_only',
          '--confirm-name',
          freeFormName,
          '--effects-digest',
          stop.data.effectsDigest,
          '--json'
        )
      ).toBe(2);
      expect(stderrJson().reason).toBe('invalid_arguments');
    });

    it('fails closed in formatPermissionsForReview and approve when any permission entry does not render', async () => {
      // Tree-form entries still render alongside baseline
      const mixed = formatPermissionsForReview({
        github: {
          baseline: 'repo-read',
          'acme/web': ['issues:write'],
        },
      } as unknown as PermissionSet);
      expect(mixed.complete).toBe(true);
      expect(mixed.lines).toEqual([
        'github baseline: repo-read',
        'github (acme/web): issues:write',
      ]);

      // Non-object provider alongside a valid provider marks incomplete
      expect(
        formatPermissionsForReview({
          vercel: { scopes: ['read:projects'] },
          custom: 'admin' as unknown as Record<string, unknown>,
        }).complete
      ).toBe(false);

      // repositories/resources with empty scopes marks incomplete
      expect(
        formatPermissionsForReview({
          github: { scopes: [], repositories: ['acme/web'] },
        }).complete
      ).toBe(false);

      // Unknown nested entry alongside valid scopes marks incomplete
      expect(
        formatPermissionsForReview({
          vercel: {
            scopes: ['read:projects'],
            extra: { nested: true },
          },
        } as unknown as PermissionSet).complete
      ).toBe(false);

      // approve fails closed with api_error when a provider is partially unrenderable
      client.scenario.get('/v1/automations/auto_partial_perm', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_partial_perm',
            planTemplate: {
              ...makeAutomation().planTemplate,
              requestedPermissions: {
                vercel: { scopes: ['read:projects'] },
                custom: 'admin' as unknown as Record<string, unknown>,
              },
            },
          })
        );
      });
      expect(await run('approve', 'auto_partial_perm', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');
    });

    it('prints partial approval without a check gutter in human mode', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      client.scenario.post(
        '/v1/automations/auto_01J9STALE/approve',
        (_req, res) => {
          res.json({
            outcome: 'partial',
            automation: makeAutomation({
              planTemplate: {
                ...makeAutomation().planTemplate,
                approval: 'pending',
                missingPermissions: {
                  github: {
                    repositories: ['acme/web'],
                    scopes: ['issues:write'],
                  },
                },
              },
            }),
          });
        }
      );

      expect(
        await run(
          'approve',
          'auto_01J9STALE',
          '--confirm-name',
          'auto_01J9STALE'
        )
      ).toBe(0);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain('Partial approval');
      expect(stderr).not.toContain('✓ Partial approval');
    });

    it('sanitizes remote automation names in status and run progress messages', async () => {
      const evilName = 'bad\x1b[31m-name';
      client.scenario.get('/v1/automations/auto_evil_spin', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_evil_spin',
            name: evilName,
            status: 'disabled',
          })
        );
      });
      client.scenario.patch('/v1/automations/auto_evil_spin', (_req, res) => {
        res.json(
          makeAutomation({
            id: 'auto_evil_spin',
            name: evilName,
            status: 'enabled',
          })
        );
      });
      expect(await run('enable', 'auto_evil_spin')).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('\x1b[31m');

      client.scenario.post('/v1/automations/runs', (_req, res) => {
        res.status(201).json({
          run: {
            id: 'run_evil_spin',
            automation: { id: 'auto_evil_spin', name: evilName },
            status: 'running',
            trigger: { type: 'manual' },
            subjects: [],
            startedAt: '2026-10-01T12:00:00Z',
            proposedPlans: [],
            links: {},
          },
        });
      });
      expect(await run('run', 'auto_evil_spin')).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('\x1b[31m');
    });

    it('throws MalformedApiResponseError on missing ids or unknown status values', async () => {
      expect(() =>
        normalizeAutomation({ name: 'no-id', status: 'enabled' })
      ).toThrow(MalformedApiResponseError);
      expect(() =>
        normalizeAutomation({ id: 'auto_1', status: 'paused' })
      ).toThrow(MalformedApiResponseError);
      expect(() => normalizeAutomation({ id: 'auto_1' })).toThrow(
        MalformedApiResponseError
      );
      expect(() => normalizeRun({ id: 'run_1', status: 'succeeded' })).toThrow(
        MalformedApiResponseError
      );
      expect(() => normalizeRun({ status: 'running' })).toThrow(
        MalformedApiResponseError
      );
      expect(() =>
        normalizePlan({ id: 'plan_1', approval: 'approved', execution: 'done' })
      ).toThrow(MalformedApiResponseError);
      expect(() =>
        normalizePlan({ approval: 'approved', execution: 'not_started' })
      ).toThrow(MalformedApiResponseError);

      // Unknown automation status surfaces api_error (exit 1) instead of guessing enabled
      client.scenario.get('/v1/automations/auto_bad_status', (_req, res) => {
        res.json({ id: 'auto_bad_status', name: 'bad', status: 'paused' });
      });
      expect(await run('enable', 'auto_bad_status', '--json')).toBe(1);
      expect(stderrJson().reason).toBe('api_error');
    });

    it('maps invalid --set and API invalid_config responses to invalid_input with exit 2', async () => {
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });
      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--set',
          'maxAgeDays=abc',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson().reason).toBe('invalid_input');

      client.scenario.patch('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.status(400).json({
          error: { code: 'invalid_config', message: 'Bad schema value' },
        });
      });
      expect(
        await run('update', 'auto_01J9STALE', '--set', 'maxAgeDays=5', '--json')
      ).toBe(2);
      expect(stderrJson().reason).toBe('invalid_input');
    });

    it('redacts inline --set values in dashboard-form update approval suggestions', async () => {
      client.isAgent = true;
      client.nonInteractive = true;

      const scriptPath = join(tempDir, 'replace-with-set.ts');
      writeFileSync(scriptPath, VALID_SCRIPT, 'utf8');

      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(
          makeAutomation({
            capabilities: {
              ...makeAutomation().capabilities,
              replaceScript: {
                allowed: true,
                warning:
                  'Replacing this script ends visual form editing in the dashboard.',
              },
            },
          })
        );
      });

      expect(
        await run(
          'update',
          'auto_01J9STALE',
          '--script',
          scriptPath,
          '--set',
          'channel=super_secret_webhook_123',
          '--set=maxAgeDays=7',
          '--json'
        )
      ).toBe(2);

      const stop = stderrJson();
      expect(stop.reason).toBe('confirmation_required');
      expect(stop.next[0].command).not.toContain('super_secret_webhook_123');
      expect(stop.next[0].command).not.toContain('maxAgeDays=7');
      expect(stop.next[0].command).toContain('--set <SETTING>');
      expect(stop.next[0].command).toContain('--set=<SETTING>');
      expect(stop.next[0].argv).not.toContain(
        'channel=super_secret_webhook_123'
      );
      expect(stop.next[0].argv).not.toContain('--set=maxAgeDays=7');
      expect(stop.next[0].argv).toContain('<SETTING>');
      expect(stop.next[0].argv).toContain('--set=<SETTING>');
      expect(stop.next[0].when).toContain('<SETTING>');
    });

    it('replaces unquotable Windows PowerShell filenames with <VALUE> in missing_scope retries', async () => {
      const evilScriptPath = join(tempDir, '$(calc).ts');
      writeFileSync(evilScriptPath, VALID_SCRIPT, 'utf8');

      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;

      const originalPlatform = Object.getOwnPropertyDescriptor(
        process,
        'platform'
      );
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      });
      try {
        expect(await run('validate', evilScriptPath, '--json')).toBe(2);
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, 'platform', originalPlatform);
        }
      }

      const err = stderrJson();
      expect(err.reason).toBe('missing_scope');
      expect(err.next[0].command).not.toContain('$(calc)');
      expect(err.next[0].command).toContain('<VALUE>');
      expect(err.next[0].command).toContain('--scope <TEAM>');
      expect(err.next[0].when).toContain('Replace each <VALUE>');
    });

    it('replaces unsafe Windows cmd.exe --cwd values with <VALUE> in pagination and recovery next steps', () => {
      const originalPlatform = Object.getOwnPropertyDescriptor(
        process,
        'platform'
      );
      Object.defineProperty(process, 'platform', {
        value: 'win32',
        configurable: true,
      });
      try {
        client.setArgv(
          'automations',
          'list',
          '--cwd',
          'C:\\repo&calc',
          '--json'
        );
        const nextStep = step(
          client,
          ['list', '--next=cur_page2'],
          'Show the next page of automations'
        );
        expect(nextStep.command).not.toContain('&calc');
        expect(nextStep.command).toContain('--cwd <VALUE>');
        expect(nextStep.argv).toContain('C:\\repo&calc');
        expect(nextStep.when).toContain('Replace each <VALUE>');
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, 'platform', originalPlatform);
        }
      }
    });

    it('writes non-interactive approval stops as single-line JSON to stderr even without --json', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.scenario.get('/v1/automations/auto_01J9STALE', (_req, res) => {
        res.json(makeAutomation());
      });

      expect(await run('delete', 'auto_01J9STALE')).toBe(2);
      expect(client.stdout.getFullOutput().slice(stdoutOffset).trim()).toBe('');
      const stderrText = client.stderr
        .getFullOutput()
        .slice(stderrOffset)
        .trim();
      expect(stderrText.split('\n')).toHaveLength(1);
      const doc = JSON.parse(stderrText);
      expect(doc.status).toBe('action_required');
      expect(doc.next[0].argv).toBeDefined();
    });

    it('skips eager getContextName team lookup on --json commands', async () => {
      let teamLookupCalled = false;
      client.scenario.get('/teams/:id', (_req, res) => {
        teamLookupCalled = true;
        res.json({ id: 'team_acme', slug: 'acme' });
      });
      client.scenario.get('/v1/automations', (_req, res) => {
        res.json({ items: [makeAutomation()], pagination: { next: null } });
      });

      expect(await run('list', '--json')).toBe(0);
      expect(teamLookupCalled).toBe(false);
    });

    it('escapes terminal control sequences in local filenames passed to validate spinner', async () => {
      client.isAgent = false;
      client.nonInteractive = false;

      const spinnerSpy = vi.spyOn(output, 'spinner');
      try {
        // Direct check runs on every OS (Windows forbids control chars in NTFS filenames)
        progress(client, false, 'Validating evil\x1b[31m-script.ts…');
        expect(spinnerSpy).toHaveBeenCalled();
        expect(String(spinnerSpy.mock.calls[0][0])).not.toContain('\x1b[31m');

        if (process.platform !== 'win32') {
          spinnerSpy.mockClear();
          const evilScriptPath = join(tempDir, 'evil\x1b[31m-script.ts');
          writeFileSync(evilScriptPath, VALID_SCRIPT, 'utf8');

          client.scenario.post('/v1/automations/validate', (_req, res) => {
            res.json({
              valid: true,
              issues: [],
              meta: {
                name: 'clean-auto',
                triggers: [],
                steps: [],
                permissions: {},
              },
            });
          });

          expect(await run('validate', evilScriptPath)).toBe(0);
          expect(spinnerSpy).toHaveBeenCalled();
          for (const call of spinnerSpy.mock.calls) {
            expect(String(call[0])).not.toContain('\x1b[31m');
          }
          expect(client.stderr.getFullOutput()).not.toContain('\x1b[31m');
        }
      } finally {
        spinnerSpy.mockRestore();
      }
    });

    it('records qualified nested telemetry keys and positional arguments', async () => {
      client.scenario.get('/v1/automations/runs/run_01J9TEL', (_req, res) => {
        res.json({
          id: 'run_01J9TEL',
          automation: { id: 'auto_1', name: 'stale-previews' },
          status: 'completed',
          trigger: { type: 'manual' },
          subjects: [],
          startedAt: '2026-10-01T12:00:00Z',
          proposedPlans: [],
          links: {},
        });
      });

      expect(await run('runs', 'inspect', 'run_01J9TEL', '--json')).toBe(0);
      expect(client.telemetryEventStore.commandSubcommand).toBe('runs:inspect');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:runs', value: 'runs' },
        { key: 'subcommand:runs:inspect', value: 'inspect' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'argument:run', value: '[REDACTED]' },
      ]);
    });
  });
});
