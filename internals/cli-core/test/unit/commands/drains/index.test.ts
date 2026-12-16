import { beforeEach, describe, expect, it } from 'vitest';
import drains from '../../../../src/commands/drains';
import {
  createSubcommand,
  drainsCommand,
  updateSubcommand,
} from '../../../../src/commands/drains/command';
import { handleUnexpectedError } from '../../../../src/commands/drains/shared';
import { help } from '../../../../src/commands/help';
import {
  DRAIN_TYPES,
  S3_COMPRESSIONS,
  S3_ENCRYPTIONS,
  S3_OBJECT_ACLS,
} from '../../../../src/util/drains/api';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const logsDrain = {
  id: 'drn_logs',
  name: 'acme-logs',
  ownerId: 'team_acme',
  createdAt: Date.now() - 60 * 60 * 1000,
  updatedAt: Date.now(),
  schemas: { log: { version: 'v1' } },
  delivery: {
    type: 'http',
    endpoint: 'https://example.com/drain',
    encoding: 'json',
    headers: { Authorization: 'Bearer secret-token' },
    secret: 'signing-secret',
  },
  status: 'enabled',
  source: { kind: 'self-served' },
};

const tracesDrain = {
  ...logsDrain,
  id: 'drn_traces',
  name: 'acme-traces',
  projectIds: ['prj_web'],
  schemas: { trace: { version: 'v1' } },
  delivery: {
    type: 'otlphttp',
    endpoint: { traces: 'https://example.com/v1/traces' },
    encoding: 'proto',
    headers: {},
  },
};

const ROLE_ARN = 'arn:aws:iam::123456789012:role/vercel-drains';
const KMS_KEY_ARN =
  'arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab';

const s3Drain = {
  ...logsDrain,
  id: 'drn_s3',
  name: 'acme-logs-archive',
  delivery: {
    type: 's3',
    endpoint: 's3://acme-logs/vercel',
    encoding: 'json',
    compression: 'none',
    fileStructure: 'hive',
    roleArn: ROLE_ARN,
    region: 'us-east-1',
    serverSideEncryption: 'AES256',
  },
};

const kmsDrain = {
  ...s3Drain,
  id: 'drn_kms',
  delivery: {
    ...s3Drain.delivery,
    compression: 'gzip',
    serverSideEncryption: 'aws:kms',
    kmsKeyId: KMS_KEY_ARN,
    objectAcl: 'bucket-owner-full-control',
  },
};

const auditDrain = {
  ...logsDrain,
  id: 'drn_audit',
  name: 'acme-audit',
  schemas: { audit_log: { version: 'v1' } },
  delivery: {
    type: 'http',
    endpoint: 'https://siem.example.com/vercel',
    encoding: 'json',
    headers: {},
  },
};

const pausedDrain = {
  ...logsDrain,
  id: 'drn_paused',
  name: 'acme-paused',
  status: 'disabled',
  disabledReason: 'disabled-by-owner',
};

const speedInsightsDrain = {
  ...logsDrain,
  id: 'drn_vitals',
  name: 'acme-vitals',
  schemas: { speed_insights: { version: 'v1' } },
  delivery: s3Drain.delivery,
};

const connectDrain = {
  ...logsDrain,
  id: 'drn_connect',
  name: 'acme-connect',
  schemas: { connect: { version: 'v1' } },
  delivery: {
    type: 'http',
    endpoint: 'https://events.example.com/connect',
    encoding: 'json',
    headers: {},
  },
};

function run(...args: string[]) {
  client.setArgv('drains', ...args);
  return drains(client);
}

function stdoutJson() {
  return JSON.parse(client.stdout.getFullOutput());
}

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

/** Answers `POST /v1/drains` with `drain` and collects the bodies sent. */
function collectCreates(drain: object = logsDrain) {
  const bodies: any[] = [];
  client.scenario.post('/v1/drains', (req, res) => {
    bodies.push(req.body);
    res.json(drain);
  });
  return bodies;
}

/**
 * Answers `GET` and `PATCH /v1/drains/:id` with `drain` and collects the
 * bodies patched.
 */
function collectUpdates(drain: { id: string }) {
  const bodies: any[] = [];
  client.scenario.get(`/v1/drains/${drain.id}`, (_req, res) => res.json(drain));
  client.scenario.patch(`/v1/drains/${drain.id}`, (req, res) => {
    bodies.push(req.body);
    res.json(drain);
  });
  return bodies;
}

const s3Options = [
  '--url',
  's3://acme-logs/vercel',
  '--region',
  'us-east-1',
  '--role-arn',
  ROLE_ARN,
];

describe('drains', () => {
  it('rejects an unknown subcommand', async () => {
    expect(await run('frobnicate')).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Unknown command frobnicate'
    );
  });

  it('tracks the subcommand and redacts option values', async () => {
    client.scenario.get('/v9/projects/:name', (req, res) =>
      res.json({ id: 'prj_web', name: req.params.name })
    );
    client.scenario.get('/v1/drains', (_req, res) => res.json({ drains: [] }));
    expect(await run('ls', '--project', 'acme-web', '--json')).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:list', value: 'ls' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('records S3 values from a closed set and redacts the rest', async () => {
    collectUpdates(kmsDrain);
    expect(
      await run(
        'update',
        'drn_kms',
        '--url',
        's3://acme-logs/vercel/v2',
        '--region',
        'us-east-1',
        '--role-arn',
        ROLE_ARN,
        '--compression',
        'gzip',
        '--encryption',
        'aws:kms:dsse',
        '--kms-key-arn',
        KMS_KEY_ARN,
        '--object-acl',
        'bucket-owner-read'
      )
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:update', value: 'update' },
      { key: 'option:url', value: '[REDACTED]' },
      { key: 'option:region', value: '[REDACTED]' },
      { key: 'option:role-arn', value: '[REDACTED]' },
      { key: 'option:compression', value: 'gzip' },
      { key: 'option:encryption', value: 'aws:kms:dsse' },
      { key: 'option:kms-key-arn', value: '[REDACTED]' },
      { key: 'option:object-acl', value: 'bucket-owner-read' },
    ]);
  });

  it('records the options that remove an S3 setting as flags', async () => {
    collectUpdates(kmsDrain);
    expect(
      await run(
        'update',
        'drn_kms',
        '--encryption',
        'AES256',
        '--no-kms-key',
        '--no-object-acl'
      )
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:update', value: 'update' },
      { key: 'option:encryption', value: 'AES256' },
      { key: 'flag:no-kms-key', value: 'TRUE' },
      { key: 'flag:no-object-acl', value: 'TRUE' },
    ]);
  });

  it('records --type audit-logs', async () => {
    expect(await run('create', '--type', 'audit-logs', '--json')).toBe(2);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'option:type', value: 'audit-logs' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('records --type connect', async () => {
    expect(await run('create', '--type', 'connect', '--json')).toBe(2);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:create', value: 'create' },
      { key: 'option:type', value: 'connect' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  describe('help', () => {
    // Help wraps at the terminal width, so the copy is compared unwrapped.
    const render = (
      command: typeof createSubcommand | typeof updateSubcommand
    ) =>
      help(command, {
        columns: 80,
        parent: drainsCommand,
        stream: { isTTY: false },
      }).replace(/\s+/g, ' ');
    const describes = (
      command: typeof createSubcommand | typeof updateSubcommand,
      name: string
    ) => command.options.find(option => option.name === name)?.description;

    it.each([
      ['type', DRAIN_TYPES, [createSubcommand]],
      ['compression', S3_COMPRESSIONS, [createSubcommand, updateSubcommand]],
      ['encryption', S3_ENCRYPTIONS, [createSubcommand, updateSubcommand]],
      ['object-acl', S3_OBJECT_ACLS, [createSubcommand, updateSubcommand]],
    ] as const)('names every value --%s takes', (option, values, commands) => {
      for (const command of commands) {
        for (const value of values) {
          expect(describes(command, option)).toContain(value);
        }
      }
    });

    it('gives --sample-rate the range it accepts', () => {
      for (const command of [createSubcommand, updateSubcommand]) {
        expect(describes(command, 'sample-rate')).toContain(
          'greater than 0 and at most 100'
        );
      }
    });

    it('explains Amazon S3 and audit logs for create', () => {
      const text = render(createSubcommand);
      expect(text).toContain('Amazon S3:');
      expect(text).toContain(
        'An s3:// URL delivers logs, traces, analytics, Speed Insights, Connect, or audit logs to a bucket.'
      );
      expect(text).toContain('It needs --region and --role-arn.');
      expect(text).toContain('vercel-team:<TEAM_ID>');
      expect(text).toContain('Audit Logs:');
      expect(text).toContain('It needs the Enterprise plan.');
      expect(text).toContain(
        'vercel drains create --name acme-logs-archive --type logs --url s3://acme-logs/vercel --region us-east-1 --role-arn arn:aws:iam::123456789012:role/vercel-drains'
      );
      expect(text).toContain('https://vercel.com/docs/cli/drains#create');
      expect(text).not.toContain('--no-kms-key');
    });

    it('explains destinations and the removal options for update', () => {
      const text = render(updateSubcommand);
      expect(text).toContain('Destinations:');
      expect(text).toContain('A drain keeps its destination.');
      expect(text).toMatch(/--no-kms-key\s+Remove the KMS key/);
      expect(text).toMatch(/--no-object-acl\s+Remove the object ACL/);
      expect(text).toContain(
        'vercel drains update drn_a1b2c3d4e5f6g7h8 --encryption AES256 --no-kms-key'
      );
      expect(text).toContain('https://vercel.com/docs/cli/drains#update');
      expect(text).not.toContain('(required');
    });

    it('links the group to the drains page and each subcommand to its section', () => {
      const group = help(drainsCommand, {
        columns: 200,
        stream: { isTTY: false },
      });
      expect(group).toContain('https://vercel.com/docs/drains');
      const anchors: Record<string, string> = {
        list: 'list',
        inspect: 'inspect',
        create: 'create',
        update: 'update',
        pause: 'pause-and-resume',
        resume: 'pause-and-resume',
        delete: 'delete',
      };
      for (const subcommand of drainsCommand.subcommands) {
        const text = help(subcommand, {
          columns: 200,
          stream: { isTTY: false },
        });
        expect(text).toContain(
          `https://vercel.com/docs/cli/drains#${anchors[subcommand.name]}`
        );
      }
    });
  });

  describe('list', () => {
    it('shows a Status column when the API returns delivery stats', async () => {
      client.scenario.get('/v1/drains', (req, res) => {
        expect(req.query.includeDeliveryStats).toBe('true');
        res.json({
          drains: [
            {
              ...logsDrain,
              deliveryStats: {
                state: 'healthy',
                totalSuccessfulDeliveries: 1999,
                totalFailedDeliveries: 1,
                totalRetriedDeliveries: 0,
                window: '24h',
              },
            },
            {
              ...tracesDrain,
              deliveryStats: {
                state: 'failing',
                totalSuccessfulDeliveries: 970,
                totalFailedDeliveries: 30,
                totalRetriedDeliveries: 0,
                window: '24h',
              },
            },
            {
              ...pausedDrain,
              deliveryStats: {
                state: 'unknown',
                totalSuccessfulDeliveries: 0,
                totalFailedDeliveries: 0,
                totalRetriedDeliveries: 0,
                window: '24h',
              },
            },
            {
              ...logsDrain,
              id: 'drn_quiet',
              deliveryStats: {
                state: 'unknown',
                totalSuccessfulDeliveries: 0,
                totalFailedDeliveries: 0,
                totalRetriedDeliveries: 0,
                window: '24h',
              },
            },
          ],
        });
      });

      expect(await run()).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('Status');
      expect(stdout).toContain('Healthy, >99.9% delivered');
      expect(stdout).toContain('Degraded, 97% delivered');
      expect(stdout).toContain('Paused');
      expect(stdout).toContain('No data');
      expect(stdout).toContain('example.com');
      expect(stdout).not.toContain('https://example.com/v1/traces');
      expect(stdout).not.toContain('secret-token');
    });

    it('hides the Status column when the API returns no delivery stats', async () => {
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [logsDrain, pausedDrain] })
      );
      expect(await run('list')).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('drn_logs');
      expect(stdout).not.toContain('Status');
      expect(stdout).not.toContain('No data');
    });

    it('lists drains without stats when the stats query fails', async () => {
      const queries: unknown[] = [];
      client.scenario.get('/v1/drains', (req, res) => {
        queries.push(req.query.includeDeliveryStats);
        if (req.query.includeDeliveryStats) {
          return res.status(503).json({
            error: {
              code: 'delivery_stats_unavailable',
              message: 'Delivery stats are unavailable',
            },
          });
        }
        res.json({ drains: [logsDrain] });
      });

      expect(await run('list')).toBe(0);
      expect(queries).toEqual(['true', undefined]);
      expect(client.stdout.getFullOutput()).toContain('drn_logs');
      expect(client.stdout.getFullOutput()).not.toContain('Status');
      expect(client.stderr.getFullOutput()).toContain(
        'Delivery status is unavailable right now.'
      );
    });

    it('prints tab-separated rows on a non-TTY stdout', async () => {
      client.stdout.isTTY = false;
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [logsDrain] })
      );
      expect(await run('list')).toBe(0);
      const [header, row] = client.stdout.getFullOutput().trim().split('\n');
      expect(header).toBe('ID\tName\tType\tEndpoint\tProjects\tAge');
      expect(row.split('\t').slice(0, 5)).toEqual([
        'drn_logs',
        'acme-logs',
        'Logs',
        'example.com',
        'All',
      ]);
    });

    it('shows only the host of endpoints that hold credentials', async () => {
      client.stdout.isTTY = false;
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({
          drains: [
            {
              ...logsDrain,
              delivery: {
                ...logsDrain.delivery,
                endpoint: 'https://user:pass@logs.acme.io:8443/in/tok?key=abc',
              },
            },
            {
              ...tracesDrain,
              delivery: { ...tracesDrain.delivery, endpoint: 'not a url' },
            },
          ],
        })
      );
      expect(await run('list')).toBe(0);
      const [, first, second] = client.stdout
        .getFullOutput()
        .trim()
        .split('\n');
      expect(first.split('\t')[3]).toBe('logs.acme.io:8443');
      expect(second.split('\t')[3]).toBe('-');
      expect(client.stdout.getFullOutput()).not.toMatch(/pass|tok|abc/);
    });

    it('shows an S3 URL in full beside the host of an HTTP endpoint', async () => {
      client.stdout.isTTY = false;
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [kmsDrain, logsDrain, auditDrain] })
      );
      expect(await run('list')).toBe(0);
      const rows = client.stdout
        .getFullOutput()
        .trim()
        .split('\n')
        .map(row => row.split('\t').slice(0, 5));
      expect(rows).toEqual([
        ['ID', 'Name', 'Type', 'Endpoint', 'Projects'],
        [
          'drn_kms',
          'acme-logs-archive',
          'Logs',
          's3://acme-logs/vercel',
          'All',
        ],
        ['drn_logs', 'acme-logs', 'Logs', 'example.com', 'All'],
        ['drn_audit', 'acme-audit', 'Audit Logs', 'siem.example.com', 'Team'],
      ]);
    });

    it('prints an S3 delivery as JSON unchanged', async () => {
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [kmsDrain] })
      );
      expect(await run('list', '--json')).toBe(0);
      expect(stdoutJson().drains[0].delivery).toEqual(kmsDrain.delivery);
    });

    it('prints redacted JSON and filters by project', async () => {
      client.scenario.get('/v9/projects/:name', (req, res) =>
        res.json({ id: 'prj_web', name: req.params.name })
      );
      client.scenario.get('/v1/drains', (req, res) => {
        expect(req.query.projectId).toBe('acme-web');
        res.json({ drains: [logsDrain] });
      });
      expect(await run('list', '--project', 'acme-web', '--json')).toBe(0);
      const json = stdoutJson();
      expect(json.pagination).toEqual({ next: null });
      expect(json.drains[0].delivery).toEqual({
        type: 'http',
        endpoint: 'https://example.com/drain',
        encoding: 'json',
        headers: { Authorization: '[REDACTED]' },
      });
      expect(client.stdout.getFullOutput()).not.toContain('signing-secret');
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('reports a project that does not exist', async () => {
      client.scenario.get('/v9/projects/:name', (_req, res) =>
        res.status(404).json({ error: { code: 'not_found', message: 'nope' } })
      );
      expect(await run('list', '--project', 'acme-wbe', '--json')).toBe(1);
      expect(stderrJson()).toMatchObject({
        reason: 'project_not_found',
        message: "Couldn't find project acme-wbe.",
      });
    });

    it('reports a failed project lookup as an API error', async () => {
      let drainsRequested = false;
      client.scenario.get('/v9/projects/:name', (_req, res) =>
        res
          .status(403)
          .json({ error: { code: 'forbidden', message: 'Not authorized' } })
      );
      client.scenario.get('/v1/drains', (_req, res) => {
        drainsRequested = true;
        res.json({ drains: [] });
      });
      expect(await run('list', '--project', 'acme-web', '--json')).toBe(1);
      expect(stderrJson()).toMatchObject({
        reason: 'permission_denied',
        message: "You can't list drains.",
        data: { remoteMessage: 'Not authorized' },
      });
      expect(drainsRequested).toBe(false);
    });

    it('pages with --limit and --next', async () => {
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [logsDrain, tracesDrain, pausedDrain] })
      );
      expect(await run('list', '--limit', '2', '--json')).toBe(0);
      const first = stdoutJson();
      expect(first.drains.map((d: { id: string }) => d.id)).toEqual([
        'drn_logs',
        'drn_traces',
      ]);
      expect(first.pagination.next).toEqual(expect.any(String));
    });

    it('continues from a --next cursor', async () => {
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [logsDrain, tracesDrain, pausedDrain] })
      );
      const cursor = Buffer.from(JSON.stringify({ offset: 2 })).toString(
        'base64url'
      );
      expect(await run('list', '--next', cursor, '--json')).toBe(0);
      expect(stdoutJson()).toMatchObject({
        drains: [{ id: 'drn_paused' }],
        pagination: { next: null },
      });
    });

    it('shows the first-use empty state', async () => {
      useUser();
      client.scenario.get('/v1/drains', (_req, res) =>
        res.json({ drains: [] })
      );
      expect(await run('list')).toBe(0);
      expect(client.stderr.getFullOutput()).toContain('No drains in');
      expect(client.stderr.getFullOutput()).toContain(
        'vercel drains create --name <NAME> --type logs --url <URL>'
      );
    });
  });

  describe('inspect', () => {
    it('prints the drain without its secret or header values', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(await run('inspect', 'drn_logs')).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('acme-logs');
      expect(stdout).toContain('Authorization');
      expect(stdout).toMatch(/Signed\s+Yes/);
      expect(stdout).not.toContain('secret-token');
      expect(stdout).not.toContain('signing-secret');
      expect(stdout).toMatch(/Endpoint\s+example\.com\n/);
    });

    it('prints the full endpoint URL with --show-full-url', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(await run('inspect', 'drn_logs', '--show-full-url')).toBe(0);
      expect(client.stdout.getFullOutput()).toMatch(
        /Endpoint\s+https:\/\/example\.com\/drain/
      );
    });

    it.each([
      [[]],
      [['--show-full-url']],
    ])('prints the settings of an S3 drain with %j', async options => {
      client.scenario.get('/v1/drains/drn_kms', (_req, res) =>
        res.json(kmsDrain)
      );
      expect(await run('inspect', 'drn_kms', ...options)).toBe(0);
      expect(
        client.stdout
          .getFullOutput()
          .trim()
          .split('\n')
          .map(row => row.trim().split(/\s{2,}/))
          .slice(0, -1)
      ).toEqual([
        ['Drain', 'acme-logs-archive'],
        ['Drain ID', 'drn_kms'],
        ['Type', 'Logs'],
        ['Endpoint', 's3://acme-logs/vercel'],
        ['Projects', 'All'],
        ['Region', 'us-east-1'],
        ['Role ARN', ROLE_ARN],
        ['External ID', 'vercel-team:team_acme'],
        ['Encoding', 'json'],
        ['Compression', 'gzip'],
        ['Encryption', 'aws:kms'],
        ['KMS Key ARN', KMS_KEY_ARN],
        ['Object ACL', 'bucket-owner-full-control'],
        ['Sources', 'All'],
        ['Environments', 'All'],
        ['Sampling', '100%'],
        ['Status', 'Enabled'],
      ]);
    });

    it('prints an audit log drain without project or sampling rows', async () => {
      client.scenario.get('/v1/drains/drn_audit', (_req, res) =>
        res.json(auditDrain)
      );
      expect(await run('inspect', 'drn_audit')).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toMatch(/Type\s+Audit Logs\n/);
      expect(stdout).toMatch(/Signed\s+No\n/);
      expect(stdout).not.toMatch(/Projects|Sampling|Sources|Environments/);
    });

    it('reports a missing drain', async () => {
      client.scenario.get('/v1/drains/drn_nope', (_req, res) =>
        res.status(404).json({ error: { code: 'not_found', message: 'nope' } })
      );
      expect(await run('inspect', 'drn_nope', '--json')).toBe(1);
      const error = stderrJson();
      expect(error).toMatchObject({
        status: 'error',
        reason: 'not_found',
        message: "Couldn't find drain drn_nope.",
      });
      expect(error.data?.docs).toBeUndefined();
    });

    it('requires a drain ID', async () => {
      expect(await run('inspect', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'missing_arguments',
        data: { docs: 'https://vercel.com/docs/cli/drains#inspect' },
      });
    });
  });

  describe('create', () => {
    it('creates a logs drain with filters, projects, and sampling', async () => {
      let body: any;
      client.scenario.get('/v9/projects/:name', (req, res) =>
        res.json({
          id: req.params.name === 'acme-web' ? 'prj_web' : 'prj_api',
          name: req.params.name,
          accountId: 'team_acme',
        })
      );
      client.scenario.post('/v1/drains', (req, res) => {
        body = req.body;
        res.json({ ...logsDrain, projectIds: ['prj_web'] });
      });

      expect(
        await run(
          'create',
          '--name',
          'acme-logs',
          '--type',
          'logs',
          '--url',
          'https://example.com/drain',
          '--encoding',
          'ndjson',
          '--header',
          'Authorization: Bearer secret-token',
          '--secret',
          'signing-secret',
          '--project',
          'acme-web,acme-api',
          '--source',
          'lambda',
          '--source',
          'edge',
          '-e',
          'production',
          '--sample-rate',
          '25',
          '--json'
        )
      ).toBe(0);

      expect(body).toEqual({
        name: 'acme-logs',
        projects: 'some',
        projectIds: ['prj_web', 'prj_api'],
        schemas: { log: { version: 'v1' } },
        delivery: {
          type: 'http',
          endpoint: 'https://example.com/drain',
          encoding: 'ndjson',
          headers: { Authorization: 'Bearer secret-token' },
          secret: 'signing-secret',
        },
        source: { kind: 'self-served' },
        sampling: [{ type: 'head_sampling', rate: 0.25 }],
        filter: {
          version: 'v2',
          filter: {
            type: 'basic',
            log: { sources: ['lambda', 'edge'] },
            deployment: { environments: ['production'] },
          },
        },
      });
      const json = stdoutJson();
      expect(json.outcome).toBe('created');
      expect(json.next[0].command).toBe('vercel drains inspect drn_logs');
      expect(client.stdout.getFullOutput()).not.toContain('secret-token');
    });

    it('creates an unsigned OTLP traces drain for all projects', async () => {
      let body: any;
      client.scenario.post('/v1/drains', (req, res) => {
        body = req.body;
        res.json(tracesDrain);
      });
      expect(
        await run(
          'create',
          '--name',
          'acme-traces',
          '--type',
          'traces',
          '--url',
          'https://example.com/v1/traces'
        )
      ).toBe(0);
      expect(body).toEqual({
        name: 'acme-traces',
        projects: 'all',
        schemas: { trace: { version: 'v1' } },
        delivery: {
          type: 'otlphttp',
          endpoint: { traces: 'https://example.com/v1/traces' },
          encoding: 'json',
          headers: {},
        },
        source: { kind: 'self-served' },
      });
      expect(client.stderr.getFullOutput()).toMatch(/Created\s+acme-traces/);
    });

    it('requires --name, --url, and --type before any request', async () => {
      expect(await run('create', '--name', 'acme', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'missing_arguments',
        message: "Can't create a drain without --url, --type.",
        data: { docs: 'https://vercel.com/docs/cli/drains#create' },
      });
    });

    it('reports every invalid option at once', async () => {
      expect(
        await run(
          'create',
          '--name',
          'acme',
          '--type',
          'traces',
          '--url',
          'ftp://example.com',
          '--source',
          'lambda',
          '--header',
          'not a header',
          '--json'
        )
      ).toBe(2);
      const error = stderrJson();
      expect(error.message).toBe(
        "Can't create the drain. 3 options are invalid."
      );
      expect(
        error.data.issues.map((issue: { field: string }) => issue.field)
      ).toEqual(['url', 'header', 'source']);
      expect(error.data.docs).toBe('https://vercel.com/docs/cli/drains#create');
    });

    it.each([
      ['ai-gateway', 'an AI Gateway drain'],
    ])('points to the dashboard for --type %s', async (type, label) => {
      useUser();
      const team = useTeam('team_acme');
      // The mock picks a random slug, which can hold characters a URL encodes.
      team.slug = 'acme';
      client.config.currentTeam = team.id;
      expect(await run('create', '--type', type, '--json')).toBe(2);
      const error = stderrJson();
      expect(error).toMatchObject({
        reason: 'invalid_arguments',
        message: `Can't create ${label} with the CLI yet.`,
      });
      expect(error.data.url).toBe('https://vercel.com/acme/~/settings/drains');
      expect(error.data.docs).toBe('https://vercel.com/docs/cli/drains#create');
    });

    it('shows the dashboard link in human output', async () => {
      useUser();
      expect(
        await run(
          'create',
          '--name',
          'gateway',
          '--type',
          'ai-gateway',
          '--url',
          'https://example.com'
        )
      ).toBe(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        "Can't create an AI Gateway drain with the CLI yet."
      );
      expect(stderr).toContain('Create it in the dashboard:');
      expect(stderr).toMatch(/https:\/\/vercel\.com\/.+\/~\/settings\/drains/);
    });

    it('links the docs above the recovery step in human output', async () => {
      expect(await run('create')).toBe(2);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(
        '  Docs            https://vercel.com/docs/cli/drains#create'
      );
      expect(stderr.indexOf('Docs')).toBeLessThan(
        stderr.indexOf('Pass every required option')
      );
    });

    it.each([
      'audit-log',
      'audit_log',
    ])('names audit-logs for --type %s', async type => {
      const creates = collectCreates();
      expect(
        await run(
          'create',
          '--name',
          'acme-audit',
          '--type',
          type,
          '--url',
          'https://siem.example.com/vercel',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        data: {
          issues: [
            {
              field: 'type',
              message: 'Use audit-logs for an audit log drain.',
            },
          ],
        },
      });
      expect(creates).toEqual([]);
    });

    it('lists the types for any other unknown --type', async () => {
      expect(
        await run(
          'create',
          '--name',
          'acme',
          '--type',
          'metrics',
          '--url',
          'https://example.com',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson().data.issues).toEqual([
        expect.objectContaining({
          field: 'type',
          message:
            'Use logs, traces, analytics, speed-insights, connect, audit-logs.',
        }),
      ]);
    });

    it('rejects --environment on drains other than logs', async () => {
      expect(
        await run(
          'create',
          '--name',
          'acme-traces',
          '--type',
          'traces',
          '--url',
          'https://example.com/v1/traces',
          '-e',
          'production',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson().data.issues).toEqual([
        expect.objectContaining({ field: 'environment' }),
      ]);
    });

    describe('Amazon S3', () => {
      it("creates a logs drain with the dashboard's defaults", async () => {
        const creates = collectCreates(s3Drain);
        expect(
          await run(
            'create',
            '--name',
            'acme-logs-archive',
            '--type',
            'logs',
            ...s3Options
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-logs-archive',
            projects: 'all',
            schemas: { log: { version: 'v1' } },
            delivery: {
              type: 's3',
              endpoint: 's3://acme-logs/vercel',
              encoding: 'json',
              compression: 'gzip',
              fileStructure: 'hive',
              roleArn: ROLE_ARN,
              region: 'us-east-1',
              serverSideEncryption: 'AES256',
            },
            source: { kind: 'self-served' },
          },
        ]);
        expect(client.stderr.getFullOutput()).toContain(
          [
            '✓ Created         acme-logs-archive',
            '  Drain ID        drn_s3',
            '  Type            Logs',
            '  Endpoint        s3://acme-logs/vercel',
            '  Projects        All',
            '  External ID     vercel-team:team_acme',
          ].join('\n')
        );
      });

      it('creates a traces drain that is not OTLP', async () => {
        const creates = collectCreates(s3Drain);
        expect(
          await run(
            'create',
            '--name',
            'acme-traces-archive',
            '--type',
            'traces',
            ...s3Options,
            '--encoding',
            'ndjson',
            '--compression',
            'gzip',
            '--object-acl',
            'bucket-owner-full-control',
            '--sample-rate',
            '10',
            '--json'
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-traces-archive',
            projects: 'all',
            schemas: { trace: { version: 'v1' } },
            delivery: {
              type: 's3',
              endpoint: 's3://acme-logs/vercel',
              encoding: 'ndjson',
              compression: 'gzip',
              fileStructure: 'hive',
              roleArn: ROLE_ARN,
              region: 'us-east-1',
              serverSideEncryption: 'AES256',
              objectAcl: 'bucket-owner-full-control',
            },
            source: { kind: 'self-served' },
            sampling: [{ type: 'head_sampling', rate: 0.1 }],
          },
        ]);
        expect(stdoutJson().outcome).toBe('created');
      });

      it('reports every invalid option at once, in option order', async () => {
        const creates = collectCreates();
        expect(
          await run(
            'create',
            '--name',
            'acme-logs',
            '--type',
            'logs',
            '--url',
            's3://Acme_Logs/vercel',
            '--header',
            'X-Token: abc',
            '--kms-key-arn',
            'alias/logs'
          )
        ).toBe(2);
        expect(client.stderr.getFullOutput()).toContain(
          [
            "Can't create the drain. 5 options are invalid.",
            '  --url           Bucket names use 3 to 63 lowercase letters, numbers, hyphens, and periods.',
            '  --header        Only drains to an HTTP endpoint take --header. Remove --header.',
            "  --region        Amazon S3 needs the bucket's AWS region. Pass --region.",
            '  --role-arn      Amazon S3 needs the IAM role Vercel assumes to write to the bucket. Pass --role-arn.',
            '  --kms-key-arn   Use a KMS key ARN, like arn:aws:kms:us-east-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab.',
          ].join('\n')
        );
        expect(client.stdout.getFullOutput()).toBe('');
        expect(creates).toEqual([]);
      });

      it('reports only the URL it cannot read', async () => {
        const creates = collectCreates();
        expect(
          await run(
            'create',
            '--name',
            'acme-logs-archive',
            '--type',
            'logs',
            '--url',
            'acme-logs/vercel',
            '--region',
            'us-east-1',
            '--role-arn',
            ROLE_ARN,
            '--json'
          )
        ).toBe(2);
        expect(stderrJson()).toMatchObject({
          message: "Can't create the drain. 1 option is invalid.",
          data: {
            issues: [
              {
                field: 'url',
                message:
                  'Use a full URL, like https://example.com/drain or s3://bucket/prefix.',
                reason: 'invalid_arguments',
              },
            ],
          },
        });
        expect(creates).toEqual([]);
      });

      it("creates a speed-insights drain with the dashboard's defaults", async () => {
        const creates = collectCreates(speedInsightsDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-vitals',
            '--type',
            'speed-insights',
            ...s3Options
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-vitals',
            projects: 'all',
            schemas: { speed_insights: { version: 'v1' } },
            delivery: {
              type: 's3',
              endpoint: 's3://acme-logs/vercel',
              encoding: 'json',
              compression: 'gzip',
              fileStructure: 'hive',
              roleArn: ROLE_ARN,
              region: 'us-east-1',
              serverSideEncryption: 'AES256',
            },
            source: { kind: 'self-served' },
          },
        ]);
        expect(client.stderr.getFullOutput()).toContain(
          [
            '✓ Created         acme-vitals',
            '  Drain ID        drn_vitals',
            '  Type            Speed Insights',
            '  Endpoint        s3://acme-logs/vercel',
            '  Projects        All',
            '  External ID     vercel-team:team_acme',
          ].join('\n')
        );
      });

      it('never reads stdin for --secret -', async () => {
        const creates = collectCreates();
        client.stdin.isTTY = false;
        client.stdin.end('signing-secret\n');
        expect(
          await run(
            'create',
            '--name',
            'acme-logs-archive',
            '--type',
            'logs',
            ...s3Options,
            '--secret',
            '-',
            '--json'
          )
        ).toBe(2);
        expect(stderrJson().data.issues).toEqual([
          {
            field: 'secret',
            message:
              'Only drains to an HTTP endpoint take --secret. Remove --secret.',
            reason: 'invalid_arguments',
          },
        ]);
        expect(client.stdin.read()?.toString()).toBe('signing-secret\n');
        expect(creates).toEqual([]);
      });
    });

    describe('audit logs', () => {
      it('creates a signed HTTP drain for the whole team', async () => {
        const creates = collectCreates(auditDrain);
        client.stdin.isTTY = false;
        client.stdin.end('signing-secret\n');
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            '--url',
            'https://siem.example.com/vercel',
            '--secret',
            '-',
            '--json'
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-audit',
            projects: 'all',
            schemas: { audit_log: { version: 'v1' } },
            delivery: {
              type: 'http',
              endpoint: 'https://siem.example.com/vercel',
              encoding: 'json',
              headers: {},
              secret: 'signing-secret',
            },
            source: { kind: 'self-served' },
          },
        ]);
        expect(stdoutJson()).toMatchObject({
          drain: { id: 'drn_audit' },
          outcome: 'created',
        });
      });

      it('prints a receipt without a Projects row', async () => {
        collectCreates(auditDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            '--url',
            'https://siem.example.com/vercel'
          )
        ).toBe(0);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          [
            '✓ Created         acme-audit',
            '  Drain ID        drn_audit',
            '  Type            Audit Logs',
            '  Endpoint        siem.example.com',
          ].join('\n')
        );
        expect(stderr).not.toContain('Projects');
      });

      it('creates an uncompressed S3 drain by default', async () => {
        const creates = collectCreates(auditDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            ...s3Options,
            '--json'
          )
        ).toBe(0);
        expect(creates[0].delivery).toMatchObject({
          type: 's3',
          compression: 'none',
        });
      });

      it('creates an encrypted, gzipped S3 drain', async () => {
        const creates = collectCreates(auditDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            ...s3Options,
            '--compression',
            'gzip',
            '--encryption',
            'aws:kms',
            '--kms-key-arn',
            KMS_KEY_ARN,
            '--json'
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-audit',
            projects: 'all',
            schemas: { audit_log: { version: 'v1' } },
            delivery: {
              type: 's3',
              endpoint: 's3://acme-logs/vercel',
              encoding: 'json',
              compression: 'gzip',
              fileStructure: 'hive',
              roleArn: ROLE_ARN,
              region: 'us-east-1',
              serverSideEncryption: 'aws:kms',
              kmsKeyId: KMS_KEY_ARN,
            },
            source: { kind: 'self-served' },
          },
        ]);
      });

      it.each([
        [
          ['--project', 'acme-web'],
          'project',
          'Audit log drains cover the whole team. Remove --project.',
        ],
        [
          ['--source', 'lambda'],
          'source',
          'Only logs drains have sources. Remove --source.',
        ],
        [
          ['--environment', 'production'],
          'environment',
          'Only logs drains filter by environment. Remove --environment.',
        ],
        [
          ['--sample-rate', '10'],
          'sample-rate',
          'Audit log drains send every event. Remove --sample-rate.',
        ],
      ])('rejects %j before any request', async (option, field, message) => {
        const creates = collectCreates(auditDrain);
        let projectLookups = 0;
        client.scenario.get('/v9/projects/:name', (req, res) => {
          projectLookups++;
          res.json({ id: 'prj_web', name: req.params.name });
        });
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            '--url',
            'https://siem.example.com/vercel',
            ...option,
            '--json'
          )
        ).toBe(2);
        expect(stderrJson().data.issues).toEqual([
          { field, message, reason: 'invalid_arguments' },
        ]);
        expect(creates).toEqual([]);
        expect(projectLookups).toBe(0);
      });

      it('reports a rule between two options with a rule of the type', async () => {
        const creates = collectCreates(auditDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            ...s3Options,
            '--encryption',
            'aws:kms',
            '--kms-key-arn',
            'arn:aws:kms:eu-west-1:123456789012:key/1234abcd-12ab-34cd-56ef-1234567890ab',
            '--sample-rate',
            '10',
            '--json'
          )
        ).toBe(2);
        expect(stderrJson()).toEqual({
          status: 'error',
          reason: 'invalid_arguments',
          message: "Can't create the drain. 2 options are invalid.",
          data: {
            docs: 'https://vercel.com/docs/cli/drains#create',
            issues: [
              {
                field: 'kms-key-arn',
                message:
                  'The key is in eu-west-1 and the bucket is in us-east-1. Use a key in us-east-1.',
                reason: 'invalid_arguments',
              },
              {
                field: 'sample-rate',
                message:
                  'Audit log drains send every event. Remove --sample-rate.',
                reason: 'invalid_arguments',
              },
            ],
          },
        });
        expect(client.stdout.getFullOutput()).toBe('');
        expect(creates).toEqual([]);
      });

      it('routes a team below Enterprise to sales', async () => {
        client.scenario.post('/v1/drains', (_req, res) =>
          res.status(402).json({
            error: {
              code: 'upgrade_required',
              message:
                'Audit Log Drains are only available on the Enterprise plan.',
            },
          })
        );
        const args = [
          'create',
          '--name',
          'acme-audit',
          '--type',
          'audit-logs',
          '--url',
          'https://siem.example.com/vercel',
        ];
        expect(await run(...args, '--json')).toBe(1);
        expect(stderrJson()).toEqual({
          status: 'error',
          reason: 'plan_upgrade_required',
          message: "Can't create the drain. It needs the Enterprise plan.",
          data: {
            remoteMessage:
              'Audit Log Drains are only available on the Enterprise plan.',
            url: 'https://vercel.com/contact/sales',
          },
        });
        expect(client.stdout.getFullOutput()).toBe('');
      });

      it('shows the plan error and the sales link in human output', async () => {
        client.scenario.post('/v1/drains', (_req, res) =>
          res.status(402).json({
            error: {
              code: 'upgrade_required',
              message:
                'Audit Log Drains are only available on the Enterprise plan.',
            },
          })
        );
        expect(
          await run(
            'create',
            '--name',
            'acme-audit',
            '--type',
            'audit-logs',
            '--url',
            'https://siem.example.com/vercel'
          )
        ).toBe(1);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          "Can't create the drain. It needs the Enterprise plan."
        );
        expect(stderr).toContain(
          'Vercel API: Audit Log Drains are only available on the Enterprise plan.'
        );
        expect(stderr).toContain(
          'Contact sales to upgrade:\n    https://vercel.com/contact/sales'
        );
      });
    });

    describe('connect', () => {
      it('creates an HTTP drain scoped to projects and sampled', async () => {
        const creates = collectCreates({
          ...connectDrain,
          projectIds: ['prj_web'],
        });
        client.scenario.get('/v9/projects/:name', (req, res) =>
          res.json({ id: 'prj_web', name: req.params.name })
        );
        expect(
          await run(
            'create',
            '--name',
            'acme-connect',
            '--type',
            'connect',
            '--url',
            'https://events.example.com/connect',
            '--project',
            'acme-web',
            '--sample-rate',
            '25'
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-connect',
            projects: 'some',
            projectIds: ['prj_web'],
            schemas: { connect: { version: 'v1' } },
            delivery: {
              type: 'http',
              endpoint: 'https://events.example.com/connect',
              encoding: 'json',
              headers: {},
            },
            source: { kind: 'self-served' },
            sampling: [{ type: 'head_sampling', rate: 0.25 }],
          },
        ]);
        expect(client.stderr.getFullOutput()).toContain(
          [
            '✓ Created         acme-connect',
            '  Drain ID        drn_connect',
            '  Type            Connect',
            '  Endpoint        events.example.com',
            '  Projects        prj_web',
          ].join('\n')
        );
        expect(client.stderr.getFullOutput()).not.toContain('External ID');
      });

      it('creates an S3 drain', async () => {
        const creates = collectCreates(connectDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-connect',
            '--type',
            'connect',
            ...s3Options,
            '--json'
          )
        ).toBe(0);
        expect(creates).toEqual([
          {
            name: 'acme-connect',
            projects: 'all',
            schemas: { connect: { version: 'v1' } },
            delivery: {
              type: 's3',
              endpoint: 's3://acme-logs/vercel',
              encoding: 'json',
              compression: 'gzip',
              fileStructure: 'hive',
              roleArn: ROLE_ARN,
              region: 'us-east-1',
              serverSideEncryption: 'AES256',
            },
            source: { kind: 'self-served' },
          },
        ]);
        expect(stdoutJson().outcome).toBe('created');
      });

      it.each([
        [
          '--source',
          'lambda',
          'source',
          'Only logs drains have sources. Remove --source.',
        ],
        [
          '--environment',
          'production',
          'environment',
          'Only logs drains filter by environment. Remove --environment.',
        ],
      ])('rejects %s before any request', async (option, value, field, message) => {
        const creates = collectCreates(connectDrain);
        expect(
          await run(
            'create',
            '--name',
            'acme-connect',
            '--type',
            'connect',
            '--url',
            'https://events.example.com/connect',
            option,
            value,
            '--json'
          )
        ).toBe(2);
        expect(stderrJson().data.issues).toEqual([
          { field, message, reason: 'invalid_arguments' },
        ]);
        expect(creates).toEqual([]);
      });
    });

    it('reports a 402 for a type every plan with drains has', async () => {
      client.scenario.post('/v1/drains', (_req, res) =>
        res.status(402).json({
          error: { code: 'payment_required', message: 'Upgrade to use drains' },
        })
      );
      expect(
        await run(
          'create',
          '--name',
          'acme',
          '--type',
          'logs',
          '--url',
          'https://example.com',
          '--json'
        )
      ).toBe(1);
      expect(stderrJson()).toEqual({
        status: 'error',
        reason: 'plan_upgrade_required',
        message: "Can't create the drain. The team's plan doesn't include it.",
        data: { remoteMessage: 'Upgrade to use drains' },
      });
    });

    it('rejects an empty secret from stdin before any request', async () => {
      const creates = collectCreates();
      client.stdin.isTTY = false;
      client.stdin.end('\n');
      expect(
        await run(
          'create',
          '--name',
          'acme',
          '--type',
          'logs',
          '--url',
          'https://example.com',
          '--secret',
          '-',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'The --secret value is empty. Pass a value, or pipe it to --secret -.',
      });
      expect(creates).toEqual([]);
    });

    it('never retries a failed create', async () => {
      let calls = 0;
      client.scenario.post('/v1/drains', (_req, res) => {
        calls++;
        res.status(500).json({ error: { code: 'internal', message: 'boom' } });
      });
      expect(
        await run(
          'create',
          '--name',
          'acme',
          '--type',
          'logs',
          '--url',
          'https://example.com',
          '--json'
        )
      ).toBe(1);
      expect(calls).toBe(1);
      expect(stderrJson()).toMatchObject({ reason: 'unknown_outcome' });
    });
  });

  describe('update', () => {
    it('keeps the stored delivery settings when changing the URL', async () => {
      let body: any;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (req, res) => {
        body = req.body;
        res.json(logsDrain);
      });
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://example.com/new',
          '--all',
          '--sample-rate',
          '100',
          '--json'
        )
      ).toBe(0);
      expect(body).toEqual({
        projects: 'all',
        delivery: {
          type: 'http',
          endpoint: 'https://example.com/new',
          encoding: 'json',
          headers: { Authorization: 'Bearer secret-token' },
          secret: 'signing-secret',
        },
        sampling: null,
      });
      expect(stdoutJson().outcome).toBe('updated');
    });

    it('asks before sending stored headers to a different origin', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net/drain',
          '--json'
        )
      ).toBe(1);
      const error = stderrJson();
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: { effects: ['Send the stored headers to the new endpoint'] },
      });
      expect(error.next[0].command).toContain('--yes');
    });

    it('reads the signing secret from stdin in the recovery command', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net',
          '--secret',
          'new-signing-secret',
          '--json'
        )
      ).toBe(1);
      expect(client.stderr.getFullOutput()).not.toContain('new-signing-secret');
      expect(stderrJson().next[0].command).toBe(
        'vercel drains update drn_logs --url https://other.example.net --secret - --json --yes'
      );
    });

    it.each([
      ['credentials', 'https://user:pass@other.example.net', 'user:pass'],
      [
        'a query',
        'https://other.example.net/?token=query-token',
        'query-token',
      ],
      ['a path', 'https://other.example.net/path-token', 'path-token'],
    ])('replaces a URL with %s in the recovery command', async (_kind, url, secret) => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(await run('update', 'drn_logs', '--url', url, '--json')).toBe(1);
      expect(client.stderr.getFullOutput()).not.toContain(secret);
      expect(stderrJson().next[0].command).toBe(
        'vercel drains update drn_logs --url "<url>" --json --yes'
      );
    });

    it('replaces inline --url and --secret values in the recovery command', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(
        await run(
          'update',
          'drn_logs',
          '--url=https://user:pass@other.example.net/drain',
          '--secret=new-signing-secret',
          '--json'
        )
      ).toBe(1);
      const output = client.stderr.getFullOutput();
      expect(output).not.toContain('user:pass');
      expect(output).not.toContain('new-signing-secret');
      expect(stderrJson().next[0].command).toBe(
        'vercel drains update drn_logs --url="<url>" --secret=- --json --yes'
      );
    });

    it('keeps a URL without a path in the recovery command', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net/',
          '--json'
        )
      ).toBe(1);
      expect(stderrJson().next[0].command).toBe(
        'vercel drains update drn_logs --url https://other.example.net/ --json --yes'
      );
    });

    it('rejects the URL placeholder before any request', async () => {
      let requested = false;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) => {
        requested = true;
        res.json(logsDrain);
      });
      // The recovery command run as is, after the shell removes the quotes.
      expect(
        await run('update', 'drn_logs', '--url', '<url>', '--yes', '--json')
      ).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        data: { issues: [{ field: 'url' }] },
      });
      expect(requested).toBe(false);
    });

    it('rejects an empty stdin secret before any PATCH', async () => {
      let patched = false;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (_req, res) => {
        patched = true;
        res.json(logsDrain);
      });
      // The recovery command run as is, with nothing piped to stdin.
      client.stdin.isTTY = false;
      client.stdin.end();
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net',
          '--secret',
          '-',
          '--yes',
          '--json'
        )
      ).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        message:
          'The --secret value is empty. Pass a value, or pipe it to --secret -.',
      });
      expect(patched).toBe(false);
    });

    it('sends the stored headers to a different origin with --yes', async () => {
      let body: any;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (req, res) => {
        body = req.body;
        res.json(logsDrain);
      });
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net/drain',
          '--yes',
          '--json'
        )
      ).toBe(0);
      expect(body.delivery).toMatchObject({
        endpoint: 'https://other.example.net/drain',
        headers: { Authorization: 'Bearer secret-token' },
      });
    });

    it('replaces the stored headers on a different origin with --header', async () => {
      let body: any;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (req, res) => {
        body = req.body;
        res.json(logsDrain);
      });
      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net/drain',
          '--header',
          'Authorization: Bearer new-token',
          '--json'
        )
      ).toBe(0);
      expect(body.delivery.headers).toEqual({
        Authorization: 'Bearer new-token',
      });
    });

    it('does nothing when the header prompt is declined', async () => {
      let patched = false;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (_req, res) => {
        patched = true;
        res.json(logsDrain);
      });
      const exitCode = run(
        'update',
        'drn_logs',
        '--url',
        'https://other.example.net/drain'
      );
      await expect(client.stderr).toOutput(
        'Send the stored headers to the new endpoint?'
      );
      client.stdin.write('n\n');
      expect(await exitCode).toBe(130);
      expect(patched).toBe(false);
      expect(client.stderr.getFullOutput()).toContain('Nothing was changed.');
    });

    it('shows both origins and the stored header names, not their values', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json({
          ...logsDrain,
          delivery: {
            ...logsDrain.delivery,
            endpoint: 'https://user:pass@example.com/drain',
            headers: {
              Authorization: 'Bearer secret-token',
              'X-Api-Key': 'secret-key',
            },
          },
        })
      );
      const exitCode = run(
        'update',
        'drn_logs',
        '--url',
        'https://other.example.net:8443/drain?token=query-token'
      );
      await expect(client.stderr).toOutput(
        'Send the stored headers to the new endpoint?'
      );
      client.stdin.write('n\n');
      expect(await exitCode).toBe(130);
      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/ {2}Endpoint {8}https:\/\/example\.com\n/);
      expect(output).toMatch(
        / {2}New endpoint {4}https:\/\/other\.example\.net:8443\n/
      );
      expect(output).toMatch(/ {2}Headers {9}Authorization, X-Api-Key\n/);
      for (const secret of [
        'secret-token',
        'secret-key',
        'user:pass',
        'query-token',
      ]) {
        expect(output).not.toContain(secret);
      }
    });

    it('shows the scheme when only the scheme changes', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      const exitCode = run(
        'update',
        'drn_logs',
        '--url',
        'http://example.com/drain'
      );
      await expect(client.stderr).toOutput(
        'Send the stored headers to the new endpoint?'
      );
      client.stdin.write('n\n');
      expect(await exitCode).toBe(130);
      const output = client.stderr.getFullOutput();
      expect(output).toMatch(/ {2}Endpoint {8}https:\/\/example\.com\n/);
      expect(output).toMatch(/ {2}New endpoint {4}http:\/\/example\.com\n/);
    });

    it('merges sources into the existing filter', async () => {
      let body: any;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json({
          ...logsDrain,
          filterV2: {
            version: 'v2',
            filter: {
              type: 'basic',
              deployment: { environments: ['production'] },
            },
          },
        })
      );
      client.scenario.patch('/v1/drains/drn_logs', (req, res) => {
        body = req.body;
        res.json(logsDrain);
      });
      expect(await run('update', 'drn_logs', '--source', 'build')).toBe(0);
      expect(body).toEqual({
        filter: {
          version: 'v2',
          filter: {
            type: 'basic',
            deployment: { environments: ['production'] },
            log: { sources: ['build'] },
          },
        },
      });
    });

    it.each([
      { version: 'v2', filter: { type: 'odata', text: "source eq 'lambda'" } },
      { version: 'v3', filter: { type: 'basic' } },
      {
        version: 'v2',
        filter: {
          type: 'basic',
          deployment: {},
          log: { legacy_excludeCachedStaticAssetLogs: true },
        },
      },
    ])('refuses to replace a filter it does not understand: %j', async filterV2 => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json({ ...logsDrain, filterV2 })
      );
      expect(
        await run('update', 'drn_logs', '-e', 'production', '--json')
      ).toBe(2);
      expect(stderrJson().data.issues[0].field).toBe('environment');
    });

    it('names the legacy setting on a migrated filter', async () => {
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json({
          ...logsDrain,
          filterV2: {
            version: 'v2',
            filter: {
              type: 'basic',
              log: { legacy_excludeCachedStaticAssetLogs: true },
            },
          },
        })
      );
      expect(
        await run('update', 'drn_logs', '--source', 'lambda', '--json')
      ).toBe(2);
      expect(stderrJson().data.issues[0].message).toContain('legacy setting');
    });

    it('rejects --environment on a traces drain', async () => {
      client.scenario.get('/v1/drains/drn_traces', (_req, res) =>
        res.json(tracesDrain)
      );
      expect(
        await run('update', 'drn_traces', '-e', 'production', '--json')
      ).toBe(2);
      expect(stderrJson().data.issues[0].field).toBe('environment');
    });

    describe('integration drains', () => {
      const integrationDrain = {
        ...logsDrain,
        id: 'drn_integration',
        delivery: {
          ...logsDrain.delivery,
          secret: { kind: 'INTEGRATION_SECRET' },
        },
        source: {
          kind: 'integration',
          integrationId: 'oac_1',
          integrationConfigurationId: 'icfg_1',
        },
      };

      it('refuses delivery changes before any PATCH', async () => {
        client.scenario.get('/v1/drains/drn_integration', (_req, res) =>
          res.json(integrationDrain)
        );
        expect(
          await run('update', 'drn_integration', '--secret', 'mine', '--json')
        ).toBe(2);
        expect(stderrJson().data.issues[0].message).toContain('integration');
      });

      it('still renames them', async () => {
        let body: any;
        client.scenario.get('/v1/drains/drn_integration', (_req, res) =>
          res.json(integrationDrain)
        );
        client.scenario.patch('/v1/drains/drn_integration', (req, res) => {
          body = req.body;
          res.json({ ...integrationDrain, name: 'renamed' });
        });
        expect(
          await run('update', 'drn_integration', '--name', 'renamed')
        ).toBe(0);
        expect(body).toEqual({ name: 'renamed' });
      });
    });

    describe('Amazon S3', () => {
      it('keeps every setting that no option names', async () => {
        const updates = collectUpdates(kmsDrain);
        expect(
          await run(
            'update',
            'drn_kms',
            '--url',
            's3://acme-logs/vercel/v2',
            '--compression',
            'none',
            '--json'
          )
        ).toBe(0);
        expect(updates).toEqual([
          {
            delivery: {
              ...kmsDrain.delivery,
              endpoint: 's3://acme-logs/vercel/v2',
              compression: 'none',
            },
          },
        ]);
        expect(stdoutJson().outcome).toBe('updated');
      });

      it('goes back to S3 managed encryption with --no-kms-key', async () => {
        const updates = collectUpdates(kmsDrain);
        expect(
          await run(
            'update',
            'drn_kms',
            '--encryption',
            'AES256',
            '--no-kms-key',
            '--no-object-acl'
          )
        ).toBe(0);
        const { kmsKeyId, objectAcl, ...kept } = kmsDrain.delivery;
        expect(updates).toEqual([
          { delivery: { ...kept, serverSideEncryption: 'AES256' } },
        ]);
      });

      it('refuses to drop a KMS key the user did not name', async () => {
        const updates = collectUpdates(kmsDrain);
        expect(
          await run('update', 'drn_kms', '--encryption', 'AES256', '--json')
        ).toBe(2);
        expect(stderrJson()).toEqual({
          status: 'error',
          reason: 'invalid_arguments',
          message: "Can't update drain drn_kms. 1 option is invalid.",
          data: {
            docs: 'https://vercel.com/docs/cli/drains#update',
            issues: [
              {
                field: 'kms-key-arn',
                message:
                  'A KMS key needs aws:kms or aws:kms:dsse encryption. Change --encryption, or pass --no-kms-key.',
                reason: 'invalid_arguments',
              },
            ],
          },
        });
        expect(updates).toEqual([]);
      });

      it('never reads stdin for --secret -', async () => {
        const updates = collectUpdates(s3Drain);
        client.stdin.isTTY = false;
        client.stdin.end('signing-secret\n');
        expect(await run('update', 'drn_s3', '--secret', '-')).toBe(2);
        expect(client.stderr.getFullOutput()).toContain(
          [
            "Can't update drain drn_s3. 1 option is invalid.",
            '  --secret        Only drains to an HTTP endpoint take --secret. Remove --secret.',
          ].join('\n')
        );
        expect(client.stdin.read()?.toString()).toBe('signing-secret\n');
        expect(updates).toEqual([]);
      });

      it('rejects setting and removing the KMS key before any request', async () => {
        expect(
          await run(
            'update',
            'drn_kms',
            '--kms-key-arn',
            KMS_KEY_ARN,
            '--no-kms-key',
            '--json'
          )
        ).toBe(2);
        expect(stderrJson().data.issues).toEqual([
          {
            field: 'kms-key-arn',
            message: "Can't use --kms-key-arn with --no-kms-key.",
            reason: 'invalid_arguments',
          },
        ]);
      });
    });

    it.each([
      [
        'an HTTP drain',
        logsDrain,
        s3Options,
        'url',
        'This drain delivers to an HTTP endpoint. To deliver to Amazon S3, create a new drain.',
      ],
      [
        'an S3 drain',
        s3Drain,
        ['--url', 'https://example.com/drain'],
        'url',
        'This drain delivers to Amazon S3. To deliver to an HTTP endpoint, create a new drain.',
      ],
      [
        'an HTTP drain',
        logsDrain,
        ['--region', 'eu-west-1'],
        'region',
        'Only drains to Amazon S3 take --region. Remove --region.',
      ],
      [
        'an HTTP drain',
        logsDrain,
        ['--no-kms-key'],
        'no-kms-key',
        'Only drains to Amazon S3 take --no-kms-key. Remove --no-kms-key.',
      ],
      [
        'a ClickHouse drain',
        {
          ...logsDrain,
          delivery: { type: 'clickhouse', endpoint: 'https://ch.example.com' },
        },
        ['--encoding', 'json'],
        'encoding',
        "This drain's destination isn't one the CLI can update. Update it in the dashboard.",
      ],
    ])('refuses to update %s with %j before any PATCH', async (_label, drain, options, field, message) => {
      const updates = collectUpdates(drain);
      expect(await run('update', drain.id, ...options, '--json')).toBe(2);
      expect(stderrJson().data.issues).toEqual([
        { field, message, reason: 'invalid_arguments' },
      ]);
      expect(updates).toEqual([]);
    });

    it('replaces the signing secret with one read from stdin', async () => {
      const updates = collectUpdates(logsDrain);
      client.stdin.isTTY = false;
      client.stdin.end('new-secret\n');
      expect(await run('update', 'drn_logs', '--secret', '-')).toBe(0);
      expect(updates).toEqual([
        { delivery: { ...logsDrain.delivery, secret: 'new-secret' } },
      ]);
    });

    describe('audit log drains', () => {
      it.each([
        [
          ['--project', 'acme-web'],
          'project',
          'Audit log drains cover the whole team. Remove --project.',
        ],
        [
          ['--source', 'lambda'],
          'source',
          'Only logs drains have sources. Remove --source.',
        ],
        [
          ['--environment', 'production'],
          'environment',
          'Only logs drains filter by environment. Remove --environment.',
        ],
        [
          ['--sample-rate', '10'],
          'sample-rate',
          'Audit log drains send every event. Remove --sample-rate.',
        ],
      ])('rejects %j before any PATCH', async (option, field, message) => {
        const updates = collectUpdates(auditDrain);
        expect(await run('update', 'drn_audit', ...option, '--json')).toBe(2);
        expect(stderrJson().data.issues).toEqual([
          { field, message, reason: 'invalid_arguments' },
        ]);
        expect(updates).toEqual([]);
      });

      it('accepts --all, which they already are', async () => {
        const updates = collectUpdates(auditDrain);
        expect(await run('update', 'drn_audit', '--all')).toBe(0);
        expect(updates).toEqual([{ projects: 'all' }]);
      });
    });

    it('requires an option to change', async () => {
      expect(await run('update', 'drn_logs', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'missing_arguments',
        data: { docs: 'https://vercel.com/docs/cli/drains#update' },
      });
    });

    it('rejects invalid options before any request', async () => {
      expect(
        await run('update', 'drn_logs', '--url', 'ftp://example.com', '--json')
      ).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'invalid_arguments',
        data: {
          issues: [{ field: 'url' }],
          docs: 'https://vercel.com/docs/cli/drains#update',
        },
      });
    });

    it('rejects --all with --project', async () => {
      expect(
        await run('update', 'drn_logs', '--all', '--project', 'acme-web')
      ).toBe(2);
    });
  });

  describe('pause', () => {
    let patched: unknown[];

    beforeEach(() => {
      patched = [];
      useUser();
      const team = useTeam('team_acme');
      team.slug = 'acme';
      client.config.currentTeam = team.id;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.patch('/v1/drains/drn_logs', (req, res) => {
        patched.push(req.body);
        res.json(pausedDrain);
      });
    });

    const effects = [
      'Pauses drain acme-logs.',
      "Data generated while it's paused won't be sent and can't be recovered.",
    ];

    it('shows a person the drain, and exits 130 when they answer no', async () => {
      const exitCode = run('pause', 'drn_logs');

      await expect(client.stderr).toOutput(
        'Pause sending data for drain drn_logs? (y/N)'
      );
      expect(client.stderr.getFullOutput()).toContain(effects.join('\n  '));
      client.stdin.write('n\n');

      expect(await exitCode).toBe(130);
      expect(patched).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('Nothing was changed.');
    });

    it('keeps No as the default answer, as before', async () => {
      const exitCode = run('pause', 'drn_logs');

      await expect(client.stderr).toOutput('(y/N)');
      client.stdin.write('\n');

      expect(await exitCode).toBe(130);
      expect(patched).toEqual([]);
    });

    it('pauses the drain when a person answers yes', async () => {
      const exitCode = run('pause', 'drn_logs');

      await expect(client.stderr).toOutput('Pause sending data for drain');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(patched).toEqual([{ status: 'disabled' }]);
      expect(client.stderr.getFullOutput()).toMatch(/Paused\s+acme-paused/);
    });

    it('needs approval with --json, with exit 1 as before', async () => {
      expect(await run('pause', 'drn_logs', '--json')).toBe(1);
      expect(patched).toEqual([]);
      expect(client.stdout.getFullOutput()).toBe('');
      const error = stderrJson();
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: { effects },
        next: [
          {
            command:
              'vercel drains pause drn_logs --json --confirm-name drn_logs',
          },
        ],
      });
      expect(error.next[0].command).not.toContain('--yes');
    });

    it('needs approval without a terminal, with exit 1 as before', async () => {
      client.stdin.isTTY = false;

      expect(await run('pause', 'drn_logs')).toBe(1);
      expect(patched).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'vercel drains pause drn_logs --confirm-name drn_logs'
      );
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;

      expect(await run('pause', 'drn_logs')).toBe(1);
      expect(patched).toEqual([]);
      expect(stderrJson()).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
      });
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;

      expect(await run('pause', 'drn_logs', '--yes')).toBe(0);
      expect(patched).toEqual([{ status: 'disabled' }]);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name drn_logs.'
      );
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      expect(await run('pause', 'drn_logs', '--yes', '--json')).toBe(0);
      expect(patched).toEqual([{ status: 'disabled' }]);
      expect(stdoutJson()).toMatchObject({
        drain: { id: 'drn_paused', name: 'acme-paused' },
        outcome: 'paused',
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name drn_logs.',
          },
        ],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;

      expect(await run('pause', 'drn_logs', ...flags)).toBe(2);
      expect(patched).toEqual([]);
      expect(stderrJson()).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'change',
          noun: 'drain',
          target: 'drn_logs',
          effects,
        },
        next: [
          { command: 'vercel drains pause drn_logs --confirm-name drn_logs' },
        ],
      });
    });

    it('pauses the drain for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;

      expect(await run('pause', 'drn_logs', '--confirm-name', 'drn_logs')).toBe(
        0
      );
      expect(patched).toEqual([{ status: 'disabled' }]);
    });

    it('pauses nothing when --confirm-name names another drain', async () => {
      expect(
        await run('pause', 'drn_logs', '--confirm-name', 'drn_other')
      ).toBe(2);
      expect(patched).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "drn_other", not the drain ID "drn_logs". Nothing was changed.'
      );
    });

    it('shows a hostile drain name only as remote text', async () => {
      client.scenario.get('/v1/drains/drn_hostile', (_req, res) =>
        res.json({
          ...logsDrain,
          id: 'drn_hostile',
          name: 'x & calc.exe\u001b[2J\u001b]8;;https://evil.example\u0007',
        })
      );
      client.isAgent = true;
      client.nonInteractive = true;

      expect(await run('pause', 'drn_hostile')).toBe(2);
      const out = client.stderr.getFullOutput() + client.stdout.getFullOutput();
      expect(out).not.toContain('\u001b[2J');
      expect(out).not.toContain('\u0007');
      const error = stderrJson();
      expect(error.next[0].command).toBe(
        'vercel drains pause drn_hostile --confirm-name drn_hostile'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      expect(await run('pause', 'drn_logs', '--confirm-name', 'drn_logs')).toBe(
        0
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:pause', value: 'pause' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });

    it('is a no-op for a paused drain', async () => {
      client.scenario.get('/v1/drains/drn_paused', (_req, res) =>
        res.json(pausedDrain)
      );
      expect(await run('pause', 'drn_paused', '--yes', '--json')).toBe(0);
      expect(stdoutJson().outcome).toBe('unchanged');
      expect(patched).toEqual([]);
    });

    it('leaves the drains update confirmation as it was', async () => {
      client.nonInteractive = true;

      expect(
        await run(
          'update',
          'drn_logs',
          '--url',
          'https://other.example.net/drain'
        )
      ).toBe(1);
      expect(patched).toEqual([]);
      const error = stderrJson();
      expect(error.reason).toBe('confirmation_required');
      expect(error.next[0].command).toContain('--yes');
      expect(error.next[0].command).not.toContain('--confirm-name');
    });
  });

  describe('resume', () => {
    it('resumes a paused drain without a prompt', async () => {
      let body: any;
      client.scenario.get('/v1/drains/drn_paused', (_req, res) =>
        res.json(pausedDrain)
      );
      client.scenario.patch('/v1/drains/drn_paused', (req, res) => {
        body = req.body;
        res.json({ ...pausedDrain, status: 'enabled' });
      });
      expect(await run('resume', 'drn_paused', '--json')).toBe(0);
      expect(body).toEqual({ status: 'enabled' });
      expect(stdoutJson().outcome).toBe('resumed');
    });

    it('explains when Vercel disabled the drain', async () => {
      client.scenario.get('/v1/drains/drn_paused', (_req, res) =>
        res.json({ ...pausedDrain, disabledReason: 'disabled-by-admin' })
      );
      client.scenario.patch('/v1/drains/drn_paused', (_req, res) =>
        res.status(400).json({
          error: {
            code: 'drain_enable_not_allowed',
            message: 'Drain is disabled by vercel',
          },
        })
      );
      expect(await run('resume', 'drn_paused', '--json')).toBe(1);
      expect(stderrJson()).toMatchObject({
        reason: 'conflict',
        message: "Can't resume drain drn_paused. Vercel disabled it.",
        data: { remoteMessage: 'Drain is disabled by vercel' },
      });
    });
  });

  describe('delete', () => {
    let deleted: string[];

    beforeEach(() => {
      deleted = [];
      useUser();
      const team = useTeam('team_acme');
      team.slug = 'acme';
      client.config.currentTeam = team.id;
      client.scenario.get('/v1/drains/drn_logs', (_req, res) =>
        res.json(logsDrain)
      );
      client.scenario.delete('/v1/drains/drn_logs', (_req, res) => {
        deleted.push('drn_logs');
        res.status(204).end();
      });
    });

    it('shows a person the drain, and exits 130 when they answer no', async () => {
      const exitCode = run('delete', 'drn_logs');

      await expect(client.stderr).toOutput('Delete drain drn_logs?');
      expect(client.stderr.getFullOutput()).toContain(
        'Deletes drain acme-logs.\n  Stops sending data to example.com.'
      );
      client.stdin.write('n\n');

      expect(await exitCode).toBe(130);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('Nothing was changed.');
    });

    it('links the delete docs section when it has no ID', async () => {
      expect(await run('delete', '--json')).toBe(2);
      expect(stderrJson()).toMatchObject({
        reason: 'missing_arguments',
        data: { docs: 'https://vercel.com/docs/cli/drains#delete' },
      });
    });

    it('shows where an S3 drain delivers before asking', async () => {
      client.scenario.get('/v1/drains/drn_s3', (_req, res) =>
        res.json(s3Drain)
      );
      const exitCode = run('delete', 'drn_s3');
      await expect(client.stderr).toOutput('Delete drain drn_s3?');
      expect(client.stderr.getFullOutput()).toContain(
        'Deletes drain acme-logs-archive.\n  Stops sending data to s3://acme-logs/vercel.'
      );
      client.stdin.write('n\n');
      expect(await exitCode).toBe(130);
    });

    it('deletes the drain when a person answers yes', async () => {
      const exitCode = run('delete', 'drn_logs');

      await expect(client.stderr).toOutput('Delete drain drn_logs?');
      client.stdin.write('y\n');

      expect(await exitCode).toBe(0);
      expect(deleted).toEqual(['drn_logs']);
    });

    it('needs approval with --json, with exit 1 as before', async () => {
      expect(await run('delete', 'drn_logs', '--json')).toBe(1);
      expect(deleted).toEqual([]);
      expect(client.stdout.getFullOutput()).toBe('');
      const error = stderrJson();
      expect(error).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel drains delete drn_logs --json --confirm-name drn_logs',
          },
        ],
      });
      expect(error.next[0].command).not.toContain('--yes');
    });

    it('needs approval without a terminal, with exit 1 as before', async () => {
      client.stdin.isTTY = false;

      expect(await run('delete', 'drn_logs')).toBe(1);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'vercel drains delete drn_logs --confirm-name drn_logs'
      );
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;

      expect(await run('delete', 'drn_logs', '--yes')).toBe(0);
      expect(deleted).toEqual(['drn_logs']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name drn_logs.'
      );
    });

    it('puts the --yes deprecation in the JSON result', async () => {
      expect(await run('rm', 'drn_logs', '--yes', '--json')).toBe(0);
      expect(deleted).toEqual(['drn_logs']);
      expect(stdoutJson()).toMatchObject({
        drain: { id: 'drn_logs', name: 'acme-logs' },
        outcome: 'deleted',
        warnings: [
          {
            reason: 'deprecated',
            message:
              '--yes is deprecated for this command. Use --confirm-name drn_logs.',
          },
        ],
      });
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;

      expect(await run('delete', 'drn_logs', ...flags)).toBe(2);
      expect(deleted).toEqual([]);
      expect(stderrJson()).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'drain',
          target: 'drn_logs',
          effects: [
            'Deletes drain acme-logs.',
            'Stops sending data to example.com.',
            'This cannot be undone.',
          ],
        },
        next: [
          {
            command: 'vercel drains delete drn_logs --confirm-name drn_logs',
          },
        ],
      });
    });

    it('deletes the drain for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;

      expect(
        await run('delete', 'drn_logs', '--confirm-name', 'drn_logs')
      ).toBe(0);
      expect(deleted).toEqual(['drn_logs']);
    });

    it('deletes nothing when --confirm-name names another drain', async () => {
      expect(
        await run('delete', 'drn_logs', '--confirm-name', 'drn_other')
      ).toBe(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "drn_other", not the drain ID "drn_logs". Nothing was changed.'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      expect(
        await run('delete', 'drn_logs', '--confirm-name', 'drn_logs')
      ).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:delete', value: 'delete' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });

  describe('errors without an API response', () => {
    it('reports a network failure as JSON with --json', () => {
      const err = Object.assign(new Error('connect ECONNREFUSED'), {
        code: 'ECONNREFUSED',
      });
      expect(handleUnexpectedError(client, true, err)).toBe(1);
      expect(stderrJson()).toMatchObject({
        status: 'error',
        reason: 'network_error',
      });
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('reports a bug as JSON in a non-interactive run', () => {
      client.nonInteractive = true;
      expect(handleUnexpectedError(client, false, new Error('oops'))).toBe(1);
      expect(stderrJson()).toMatchObject({ reason: 'internal_error' });
    });
  });
});
