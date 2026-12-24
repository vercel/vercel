import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import alerts from '../../../../src/commands/alerts';
import {
  getMuteExpiresAt,
  parseMuteDuration,
} from '../../../../src/commands/alerts/group-actions';
import * as linkModule from '../../../../src/util/projects/link';
import * as getScopeModule from '../../../../src/util/get-scope';
import output from '../../../../src/output-manager';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/get-scope');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedGetScope = vi.mocked(getScopeModule.default);

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const unsafeRemoteText = 'bad\u001b[2J\u0007\r\n\u0085\u202e\u200bvalue';

const ackAction = {
  type: 'acknowledge',
  owner: { type: 'user', id: 'user_1' },
  timestamp: 1792500000000,
};

const mutedAction = {
  type: 'muted',
  owner: { type: 'user', id: 'user_1' },
  timestamp: 1792500000000,
  expiresAt: 1792503600000,
  detectionKeys: ['/api/checkout_5xx_'],
  ruleIds: ['ar_1', 'ar_2'],
  coverage: 'all',
};

function v4Group(overrides: Record<string, unknown> = {}) {
  return {
    id: 'grp_1',
    teamId: 'team_dummy',
    revision: 'rev_1',
    projectId: 'prj_alerts',
    title: 'Checkout errors',
    type: 'error_anomaly',
    status: 'active',
    recordedStartedAt: 1792400000000,
    latestEventAt: 1792500000000,
    actions: [],
    alerts: [],
    ...overrides,
  };
}

function mockLinkedProject() {
  mockedGetLinkedProject.mockResolvedValue({
    status: 'linked',
    project: {
      id: 'prj_alerts',
      name: 'alerts-project',
      accountId: 'team_dummy',
      updatedAt: Date.now(),
      createdAt: Date.now(),
    },
    org: { id: 'team_dummy', slug: 'my-team', type: 'team' },
  });
}

function mockTeamScope() {
  mockedGetScope.mockResolvedValue({
    contextName: 'my-team',
    team: { id: 'team_dummy', slug: 'my-team' } as any,
    user: { id: 'user_dummy' } as any,
    app: null,
  });
}

function apiError(res: any, status: number, message = 'nope', code?: string) {
  res.statusCode = status;
  res.json({ error: { code: code ?? `http_${status}`, message } });
}

describe('alerts --view acknowledged and muted', () => {
  let requestQuery: Record<string, unknown> | undefined;
  let response: Record<string, unknown>;
  let responseStatus: number | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    mockLinkedProject();
    mockTeamScope();
    vi.mocked(getScopeModule.detectExplicitScope).mockReturnValue(false);
    requestQuery = undefined;
    responseStatus = undefined;
    response = {
      groups: [
        v4Group({ id: 'grp_acked', title: 'Acked', actions: [ackAction] }),
      ],
      pagination: { count: 1, next: null },
      counts: { important: 0, other: 0, acknowledged: 1, muted: 0 },
      truncated: false,
    };
    client.scenario.get('/alerts/v4/groups', (req, res) => {
      requestQuery = req.query as Record<string, unknown>;
      if (responseStatus) {
        return apiError(res, responseStatus, unsafeRemoteText);
      }
      res.json(response);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('lists the v4 acknowledged view for the linked project', async () => {
    client.setArgv('alerts', '--view', 'acknowledged', '--json');

    expect(await alerts(client)).toBe(0);
    expect(requestQuery).toEqual({
      teamId: 'team_dummy',
      projectId: 'prj_alerts',
      views: 'acknowledged',
      sort: 'date',
      limit: '20',
    });
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      groups: response.groups,
      pagination: { next: null },
    });
  });

  it('passes filters and the cursor, and prints the next page command', async () => {
    response.pagination = { count: 1, next: 'cursor_2' };
    client.setArgv(
      'alerts',
      '--view',
      'muted',
      '--all',
      '--type',
      'error_anomaly',
      '--since',
      '2026-11-01T00:00:00.000Z',
      '--limit',
      '5',
      '--next',
      'cursor_1'
    );

    expect(await alerts(client)).toBe(0);
    expect(requestQuery).toMatchObject({
      views: 'muted',
      types: 'error_anomaly',
      from: '2026-11-01T00:00:00.000Z',
      limit: '5',
      cursor: 'cursor_1',
    });
    expect(requestQuery?.projectId).toBeUndefined();
    const out = client.stderr.getFullOutput();
    expect(out).toContain('Muted Until');
    expect(out).toContain('Coverage');
    expect(out).toContain('--next=cursor_2');
  });

  it('warns when the API snapshot was truncated', async () => {
    response.truncated = true;
    client.setArgv('alerts', '--view', 'acknowledged', '--json');

    expect(await alerts(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.warnings[0].reason).toBe('truncated');
  });

  it.each([
    false,
    true,
  ])('pins relative bounds in the next page command (json=%s)', async json => {
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse('2026-11-25T12:00:00Z'));
    response.pagination = { count: 1, next: 'cursor_2' };
    client.setArgv(
      'alerts',
      '--view',
      'muted',
      '--since',
      '7d',
      '--until',
      'now',
      ...(json ? ['--json'] : [])
    );

    expect(await alerts(client)).toBe(0);
    const firstQuery = { ...requestQuery };
    const command = json
      ? JSON.parse(client.stdout.getFullOutput()).next[0].command
      : client.stderr.getFullOutput().split('Next page:\n    ')[1].trim();
    expect(command).not.toContain('--since 7d');
    expect(command).not.toContain('--until now');
    expect(command).toContain(`--since ${firstQuery.from}`);
    expect(command).toContain(`--until ${firstQuery.to}`);
    clock.mockReturnValue(Date.parse('2026-11-25T13:00:00Z'));
    client.setArgv(...command.split(' ').slice(1));

    expect(await alerts(client)).toBe(0);
    expect(requestQuery).toEqual({ ...firstQuery, cursor: 'cursor_2' });
  });

  it('does not silently widen a linked-project view to another team', async () => {
    vi.mocked(getScopeModule.detectExplicitScope).mockReturnValue(true);
    mockedGetScope.mockResolvedValue({
      contextName: 'other-team',
      team: { id: 'team_other', slug: 'other-team' } as any,
      user: { id: 'user_dummy' } as any,
      app: null,
    });
    client.setArgv(
      'alerts',
      '--view',
      'muted',
      '--scope',
      'other-team',
      '--json'
    );

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
    expect(JSON.parse(client.stdout.getFullOutput()).error.code).toBe(
      'INVALID_ARGUMENTS'
    );
  });

  it('keeps project filtering when --scope selects the linked team', async () => {
    vi.mocked(getScopeModule.detectExplicitScope).mockReturnValue(true);
    client.setArgv('alerts', '--view', 'muted', '--scope', 'my-team', '--json');

    expect(await alerts(client)).toBe(0);
    expect(requestQuery).toMatchObject({
      teamId: 'team_dummy',
      projectId: 'prj_alerts',
    });
  });

  it('sanitizes all remote table text', async () => {
    response.groups = [
      v4Group({
        title: unsafeRemoteText,
        id: unsafeRemoteText,
        type: unsafeRemoteText,
        status: unsafeRemoteText,
      }),
    ];
    client.setArgv('alerts', '--view', 'muted');

    expect(await alerts(client)).toBe(0);
    const out = client.stderr.getFullOutput();
    expect(out.match(/bad\\nvalue/g)).toHaveLength(4);
    expect(out).not.toMatch(/[\u0007\u000d\u0085\u202e\u200b]/);
    expect(out).not.toContain('\u001b[2J');
  });

  it('preserves remote table data in JSON', async () => {
    response.groups = [
      v4Group({ title: unsafeRemoteText, id: unsafeRemoteText }),
    ];
    client.setArgv('alerts', '--view', 'muted', '--json');

    expect(await alerts(client)).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput()).groups).toEqual(
      response.groups
    );
  });

  it('does not use an API message as error copy', async () => {
    responseStatus = 422;
    client.setArgv('alerts', '--view', 'muted', '--json');

    expect(await alerts(client)).toBe(1);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.error.message).toBe(
      'Could not fetch muted alerts. Re-run with --debug for details.'
    );
    expect(client.stderr.getFullOutput()).not.toContain(unsafeRemoteText);
  });

  it('rejects a malformed cursor before calling the API', async () => {
    client.setArgv(
      'alerts',
      '--view',
      'muted',
      '--next',
      'not a cursor',
      '--json'
    );

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
  });

  it.each([
    ['acknowledged', 'acknowledge'],
    ['muted', 'mute'],
  ])('rejects a group ID passed to `alerts --view %s` instead of listing', async (view, action) => {
    client.setArgv('alerts', '--view', view, 'grp_1');

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
    const out = client.stderr.getFullOutput();
    expect(out).toContain(`\`alerts --view ${view}\` takes no arguments`);
    expect(out).toContain(`alerts ${action} <group-id>`);
  });

  it.each([
    ['grp_1', '--view', 'muted'],
    ['grp_1', '--view=muted'],
    ['ls', 'grp_1', '--view', 'muted'],
    ['list', 'grp_1', '--view=muted'],
    ['ls', '--view', 'muted', 'grp_1'],
    ['list', '--view=muted', 'grp_1'],
  ])('rejects unmatched positionals in %j', async (...args) => {
    client.setArgv('alerts', ...args);

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain('takes no arguments');
  });

  it('exits 2 for an invalid --format', async () => {
    client.setArgv('alerts', '--view', 'acknowledged', '--format', 'xml');

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
  });

  it('emits an agent error payload for an invalid --format', async () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
    client.nonInteractive = true;
    client.setArgv('alerts', '--view', 'muted', '--format', 'xml');

    await expect(alerts(client)).rejects.toThrow('process.exit called');
    expect(requestQuery).toBeUndefined();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
    expect(exitSpy).toHaveBeenCalledWith(2);
  });

  it.each(['ls', 'list'])('also works after `%s`', async subcommand => {
    client.setArgv('alerts', subcommand, '--view', 'muted', '--json');

    expect(await alerts(client)).toBe(0);
    expect(requestQuery?.views).toBe('muted');
  });

  it('rejects an unknown view before calling the API', async () => {
    client.setArgv('alerts', '--view', 'resolved');

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(
      '`--view` must be one of: acknowledged, muted.'
    );
  });

  it('rejects --ai with --view', async () => {
    client.setArgv('alerts', '--view', 'muted', '--ai');

    expect(await alerts(client)).toBe(2);
    expect(requestQuery).toBeUndefined();
    expect(client.stderr.getFullOutput()).toContain(
      '`--ai` and `--view` cannot be used together'
    );
  });

  it('rejects --next without --view', async () => {
    let listed = false;
    client.scenario.get('/alerts/v3/groups', (_req, res) => {
      listed = true;
      res.json([]);
    });
    client.setArgv('alerts', '--next', 'cursor_1');

    expect(await alerts(client)).toBe(2);
    expect(listed).toBe(false);
    expect(client.stderr.getFullOutput()).toContain(
      '`--next` pages the `--view` lists only'
    );
  });
});

describe('alerts acknowledge, unacknowledge, mute, unmute', () => {
  let patches: Array<{ body: any; headers: Record<string, unknown> }>;
  let current: ReturnType<typeof v4Group>;
  let readStatus: number | undefined;
  let patchHandler: ((req: any, res: any) => void) | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    patches = [];
    current = v4Group();
    readStatus = undefined;
    patchHandler = undefined;
    mockedGetLinkedProject.mockResolvedValue({ status: 'not_linked' } as any);
    mockTeamScope();
    vi.mocked(getScopeModule.detectExplicitScope).mockReturnValue(false);
    client.scenario.get('/alerts/v4/groups/:groupId', (req, res) => {
      expect(req.query).toEqual({ teamId: 'team_dummy' });
      if (readStatus) {
        return apiError(res, readStatus);
      }
      res.json(current);
    });
    client.scenario.patch('/alerts/v4/groups/:groupId', (req, res) => {
      expect(req.params.groupId).toBe('grp_1');
      expect(req.query).toEqual({ teamId: 'team_dummy' });
      patches.push({ body: req.body, headers: req.headers });
      if (patchHandler) {
        return patchHandler(req, res);
      }
      const { type } = req.body;
      if (type === 'ack') {
        res.json({
          type,
          group: v4Group({ actions: req.body.ack ? [ackAction] : [] }),
        });
      } else if (type === 'mute') {
        res.json({
          type,
          group: v4Group({
            actions: [{ ...mutedAction, expiresAt: req.body.expiresAt }],
          }),
          mutes: [{ ruleId: 'ar_new', expiresAt: req.body.expiresAt }],
        });
      } else if (type === 'updateMute') {
        res.json({
          type,
          group: v4Group({
            actions: [{ ...mutedAction, expiresAt: req.body.expiresAt }],
          }),
          mutes: req.body.ruleIds.map((ruleId: string) => ({
            ruleId,
            expiresAt: req.body.expiresAt,
          })),
        });
      } else {
        res.json({ type, group: v4Group(), removedRuleIds: req.body.ruleIds });
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    'acknowledge',
    'mute',
    'unmute',
  ])('sanitizes remote text in the %s receipt and piped identifier', async verb => {
    current = v4Group({
      id: unsafeRemoteText,
      actions: verb === 'unmute' ? [mutedAction] : [],
    });
    patchHandler = (req, res) =>
      res.json({
        type: req.body.type,
        group: v4Group({ title: unsafeRemoteText }),
        removedRuleIds: req.body.ruleIds,
      });
    client.stdout.isTTY = false;
    client.setArgv(
      'alerts',
      verb,
      'grp_1',
      ...(verb === 'acknowledge' ? [] : ['--confirm-name', 'grp_1'])
    );

    expect(await alerts(client)).toBe(0);
    expect(client.stdout.getFullOutput()).toBe('bad\\nvalue\n');
    expect(client.stderr.getFullOutput()).toContain('bad\\nvalue');
    expect(client.stderr.getFullOutput()).not.toMatch(
      /[\u0007\u000d\u0085\u202e\u200b]/
    );
    expect(client.stderr.getFullOutput()).not.toContain('\u001b[2J');
  });

  it('preserves remote mutation data in JSON but uses the input ID in next commands', async () => {
    current = v4Group({ id: unsafeRemoteText });
    patchHandler = (_req, res) => res.json({ type: 'ack', group: current });
    client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

    expect(await alerts(client)).toBe(0);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.group.id).toBe(unsafeRemoteText);
    expect(payload.next[0].command).toContain('alerts inspect grp_1');
    expect(payload.next[0].command).not.toContain('bad');
  });

  it('maps API error messages to stable copy', async () => {
    patchHandler = (_req, res) => apiError(res, 422, unsafeRemoteText);
    client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

    expect(await alerts(client)).toBe(1);
    expect(JSON.parse(client.stdout.getFullOutput()).error.message).toBe(
      'Could not acknowledge the alert group. Re-run with --debug for details.'
    );
  });

  it.each([
    'mute',
    'unmute',
  ])('reports rejected later %s batches without claiming completion', async verb => {
    const ruleIds = Array.from({ length: 150 }, (_, i) => `ar_${i}`);
    current = v4Group({
      actions: [{ ...mutedAction, ruleIds, coverage: 'partial' }],
    });
    patchHandler = (req, res) =>
      patches.length === 1
        ? res.json({
            type: req.body.type,
            group: v4Group(),
            removedRuleIds: req.body.ruleIds,
          })
        : apiError(res, 403);
    vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
    client.nonInteractive = true;
    client.setArgv('alerts', verb, 'grp_1', '--confirm-name', 'grp_1');

    await expect(alerts(client)).rejects.toThrow('process.exit called');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      reason: 'partial_failure',
      retryable: false,
      data: {
        remote: 'none',
        phase: verb === 'mute' ? 'updateMute' : 'unmute',
        succeeded: 100,
        total: 150,
        failed: 50,
        unknown: 0,
        ...(verb === 'mute' ? { createMute: 'not_started' } : {}),
      },
    });
    expect(patches).toHaveLength(2);
  });

  describe.each(['mute', 'unmute'] as const)('%s approval', verb => {
    beforeEach(() => {
      current = v4Group({
        actions: [
          {
            ...mutedAction,
            owner: { type: 'user', id: 'user_someone_else' },
          },
        ],
      });
    });

    it.each([
      'json',
      'non-interactive',
      'piped-stdin',
      'ci',
      'agent',
    ])('performs no writes without consent in %s mode', async mode => {
      client.nonInteractive = true;
      client.jsonMode = { errorWritten: false };
      client.isAgent = mode === 'agent';
      if (mode === 'piped-stdin') client.stdin.isTTY = false;
      client.setArgv(
        'alerts',
        verb,
        'grp_1',
        ...(mode === 'json' ? ['--json'] : [])
      );
      const confirm = vi.spyOn(client.input, 'confirm');

      expect(await alerts(client)).toBe(2);
      expect(patches).toEqual([]);
      expect(confirm).not.toHaveBeenCalled();
      expect(client.stdout.getFullOutput()).toBe('');
      const preview = JSON.parse(client.stderr.getFullOutput());
      expect(preview.reason).toBe('confirmation_required');
      expect(preview.data.effects.join('\n')).toContain('ar_1');
      expect(preview.data.effects.join('\n')).toContain('ar_2');
      expect(preview.data.effects.join('\n')).toContain('other users');
      expect(preview.data.effects.join('\n')).toContain('other alert groups');
    });

    it.each([
      true,
      false,
    ])('previews shared rules and defaults to No (stdout TTY=%s)', async stdoutTTY => {
      client.stdin.isTTY = true;
      client.stdout.isTTY = stdoutTTY;
      const confirm = vi
        .spyOn(client.input, 'confirm')
        .mockResolvedValue(false);
      client.setArgv('alerts', verb, 'grp_1');

      expect(await alerts(client)).toBe(130);
      expect(confirm).toHaveBeenCalledWith(expect.any(String), false);
      expect(patches).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('ar_1');
      expect(client.stderr.getFullOutput()).toContain('ar_2');
      expect(client.stderr.getFullOutput()).toContain('other users');
    });

    it('rejects an approval for a different group without writing', async () => {
      client.nonInteractive = true;
      client.jsonMode = { errorWritten: false };
      client.setArgv('alerts', verb, 'grp_1', '--confirm-name', 'grp_other');

      expect(await alerts(client)).toBe(2);
      expect(patches).toEqual([]);
      expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
        'invalid_arguments'
      );
    });

    it('requires agents to return the preview digest as well as the group ID', async () => {
      client.nonInteractive = true;
      client.isAgent = true;
      client.jsonMode = { errorWritten: false };
      client.setArgv('alerts', verb, 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(2);
      expect(patches).toEqual([]);
      const preview = JSON.parse(client.stderr.getFullOutput());
      expect(preview.reason).toBe('confirmation_required');
      client.jsonMode = { errorWritten: false };
      client.setArgv(
        'alerts',
        verb,
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--effects-digest',
        preview.data.effectsDigest,
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.length).toBeGreaterThan(0);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        verb === 'mute' ? 'updated' : 'unmuted'
      );
    });

    it('rejects a stale effects digest without writing', async () => {
      client.nonInteractive = true;
      client.jsonMode = { errorWritten: false };
      client.setArgv(
        'alerts',
        verb,
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--effects-digest',
        'stale'
      );

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
      expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(
        'effects_changed'
      );
    });

    it('rechecks shared rules after a person approves the preview', async () => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
      client.setArgv('alerts', verb, 'grp_1');

      expect(await alerts(client)).toBe(0);
      expect(patches.length).toBeGreaterThan(0);
    });

    it('does not write when shared rules change while the prompt is open', async () => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        current = v4Group({
          actions: [{ ...mutedAction, ruleIds: ['ar_new'] }],
        });
        return true;
      });
      client.setArgv('alerts', verb, 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'changed while approval was pending'
      );
    });
  });

  describe('approval digest effects', () => {
    const detections = [
      { id: 'al_1', projectId: 'prj_alerts', detectionKey: 'key_a' },
      { id: 'al_2', projectId: 'prj_alerts', detectionKey: 'key_b' },
    ];
    const mutes = [
      { ...mutedAction, ruleIds: ['ar_1'], detectionKeys: ['key_a'] },
      { ...mutedAction, ruleIds: ['ar_2'], detectionKeys: ['key_b'] },
    ];

    beforeEach(() => {
      current = v4Group({ alerts: detections, actions: mutes });
    });

    async function preview(verb: 'mute' | 'unmute', flags: string[] = []) {
      client.nonInteractive = true;
      client.isAgent = true;
      client.jsonMode = { errorWritten: false };
      client.setArgv('alerts', verb, 'grp_1', ...flags, '--json');
      expect(await alerts(client)).toBe(2);
      expect(patches).toEqual([]);
      return JSON.parse(client.stderr.getFullOutput()).data
        .effectsDigest as string;
    }

    function approve(
      verb: 'mute' | 'unmute',
      digest: string,
      flags: string[] = []
    ) {
      client.jsonMode = { errorWritten: false };
      client.setArgv(
        'alerts',
        verb,
        'grp_1',
        ...flags,
        '--confirm-name',
        'grp_1',
        '--effects-digest',
        digest,
        '--json'
      );
    }

    it.each([
      'mute',
      'unmute',
    ] as const)('%s accepts harmless detection updates and ordering changes between agent runs', async verb => {
      const digest = await preview(verb);
      current = v4Group({
        alerts: [
          {
            ...detections[1],
            status: 'resolved',
            title: 'Updated',
            ai: { summary: 'New summary' },
          },
          detections[0],
          { ...detections[0], id: 'al_repeat' },
        ],
        actions: [...mutes].reverse().map(action => ({
          ...action,
          owner: { type: 'user', id: 'user_changed' },
          timestamp: 1792500001000,
        })),
      });
      approve(verb, digest);

      expect(await alerts(client)).toBe(0);
      expect(patches.map(patch => patch.body.type)).toEqual([
        verb === 'mute' ? 'updateMute' : 'unmute',
      ]);
      expect(patches[0].body.ruleIds).toEqual(['ar_2', 'ar_1']);
    });

    it.each([
      'mute',
      'unmute',
    ] as const)('%s accepts new same-pattern detections while the prompt is open', async verb => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        current = v4Group({
          alerts: [...detections]
            .reverse()
            .concat({ ...detections[0], id: 'al_repeat' }),
          actions: [
            {
              ...mutedAction,
              detectionKeys: ['key_b', 'key_a'],
              ruleIds: ['ar_2', 'ar_1'],
            },
          ],
        });
        return true;
      });
      client.setArgv('alerts', verb, 'grp_1');

      // The same rules can be regrouped into actions with different attribution.
      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(1);
    });

    it('rejects a new group mute pattern before any write', async () => {
      const digest = await preview('mute');
      current = v4Group({
        revision: 'rev_2',
        alerts: [
          ...detections,
          { ...detections[0], id: 'al_new', detectionKey: 'key_new' },
        ],
        actions: mutes,
      });
      approve('mute', digest);

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('effects_changed');
    });

    it.each([
      false,
      true,
    ])('keeps the approved revision when a pattern arrives during mute updates (agent=%s)', async agent => {
      current = v4Group({
        alerts: detections,
        actions: [
          { ...mutedAction, detectionKeys: ['key_a'], coverage: 'partial' },
        ],
      });
      let createdMute = false;
      patchHandler = (req, res) => {
        if (req.body.type === 'updateMute') {
          current = v4Group({
            revision: 'rev_2',
            alerts: [
              ...detections,
              { ...detections[0], id: 'al_new', detectionKey: 'key_new' },
            ],
            actions: [
              {
                ...mutedAction,
                detectionKeys: ['key_a'],
                coverage: 'partial',
                expiresAt: req.body.expiresAt,
              },
            ],
          });
          return res.json({ type: 'updateMute', group: current });
        }
        // The API rejects creation against a changed set of group patterns.
        if (req.headers['if-match'] !== current.revision) {
          return apiError(res, 412);
        }
        createdMute = true;
        res.json({ type: 'mute', group: current });
      };
      if (agent) {
        approve('mute', await preview('mute'));
        const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
          throw new Error('process.exit called');
        }) as never);

        await expect(alerts(client)).rejects.toThrow('process.exit called');
        expect(exitSpy).toHaveBeenCalledWith(1);
        expect(JSON.parse(client.stderr.getLastChunk({}))).toMatchObject({
          reason: 'partial_failure',
          retryable: false,
          data: {
            phase: 'mute',
            createMute: 'failed',
            updatedMutes: { succeeded: 2, total: 2 },
          },
        });
      } else {
        client.stdin.isTTY = true;
        vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
        client.setArgv('alerts', 'mute', 'grp_1');

        expect(await alerts(client)).toBe(1);
        expect(client.stderr.getFullOutput()).toContain(
          '2 existing mutes were already updated'
        );
      }
      expect(patches.map(patch => patch.body.type)).toEqual([
        'updateMute',
        'mute',
      ]);
      expect(patches[1].headers['if-match']).toBe('rev_1');
      expect(createdMute).toBe(false);
      expect(client.stdout.getFullOutput()).toBe('');
    });

    it('does not bind unmute to unrelated group patterns or revision', async () => {
      const digest = await preview('unmute');
      current = v4Group({
        revision: 'rev_2',
        alerts: [{ ...detections[0], id: 'al_new', detectionKey: 'key_new' }],
        actions: mutes,
      });
      approve('unmute', digest);

      expect(await alerts(client)).toBe(0);
      expect(patches[0].body).toEqual({
        type: 'unmute',
        ruleIds: ['ar_1', 'ar_2'],
      });
    });

    it.each([
      'mute',
      'unmute',
    ] as const)('%s rejects a rule expiry change between agent runs', async verb => {
      const digest = await preview(verb);
      current = v4Group({
        alerts: detections,
        actions: [{ ...mutes[0], expiresAt: null }, mutes[1]],
      });
      approve(verb, digest);

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain('effects_changed');
    });

    it.each([
      'mute',
      'unmute',
    ] as const)('%s rejects a rule target change while the prompt is open', async verb => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        current = v4Group({
          alerts: detections,
          actions: [{ ...mutes[0], detectionKeys: ['key_new'] }, mutes[1]],
        });
        return true;
      });
      client.setArgv('alerts', verb, 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
    });

    it('binds --detection approval to its pattern rather than unrelated alerts and mutes', async () => {
      const flags = ['--detection', 'al_1'];
      const digest = await preview('mute', flags);
      current = v4Group({
        revision: 'rev_2',
        alerts: [
          detections[0],
          { ...detections[1], id: 'al_new', detectionKey: 'key_new' },
        ],
        actions: [{ ...mutedAction, ruleIds: ['ar_other'] }],
      });
      approve('mute', digest, flags);

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(1);
      expect(patches[0].body).toMatchObject({
        type: 'mute',
        detectionId: 'al_1',
      });
      expect(patches[0].headers['if-match']).toBe('rev_2');
    });

    it('uses the refreshed revision after a --detection approval prompt', async () => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        current = v4Group({
          revision: 'rev_2',
          alerts: [
            detections[0],
            { ...detections[1], id: 'al_new', detectionKey: 'key_new' },
          ],
          actions: mutes,
        });
        return true;
      });
      client.setArgv('alerts', 'mute', 'grp_1', '--detection', 'al_1');

      expect(await alerts(client)).toBe(0);
      expect(patches[0].headers['if-match']).toBe('rev_2');
    });

    it.each([
      'changed',
      'removed',
    ])('rejects --detection approval when its target is %s', async change => {
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        current = v4Group({
          alerts:
            change === 'removed'
              ? []
              : [{ ...detections[0], detectionKey: 'key_new' }],
          actions: mutes,
        });
        return true;
      });
      client.setArgv('alerts', 'mute', 'grp_1', '--detection', 'al_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
    });
  });

  describe('acknowledge', () => {
    it('acknowledges a group through the v4 PATCH endpoint', async () => {
      client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body)).toEqual([{ type: 'ack', ack: true }]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('acknowledged');
      expect(payload.group.actions[0].type).toBe('acknowledge');
    });

    it('prints a receipt', async () => {
      client.setArgv('alerts', 'acknowledge', 'grp_1');

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(1);
      expect(client.stderr.getFullOutput()).toContain('Acknowledged');
    });

    it('reports an already acknowledged group as unchanged', async () => {
      current = v4Group({ actions: [ackAction] });
      client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(0);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        'unchanged'
      );
    });

    it('unacknowledges a group', async () => {
      current = v4Group({ actions: [ackAction] });
      client.setArgv('alerts', 'unacknowledge', 'grp_1', '--json');

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body)).toEqual([{ type: 'ack', ack: false }]);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        'unacknowledged'
      );
    });

    it('explains a permission error', async () => {
      patchHandler = (_req, res) => apiError(res, 403);
      client.setArgv('alerts', 'acknowledge', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'permission to update alerts'
      );
    });

    it('explains a team without alert group actions enabled', async () => {
      patchHandler = (_req, res) =>
        apiError(
          res,
          403,
          'Alert group acknowledgement and mute actions are not enabled for this team.',
          'feature_not_enabled'
        );
      client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

      expect(await alerts(client)).toBe(1);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.error.message).toBe(
        "Alert group actions are in limited preview and aren't enabled for this team yet."
      );
      expect(payload.error.code).toBe('feature_not_enabled');
      // The team scope is fine, so the scope hint would mislead.
      expect(payload.hint).toBeUndefined();
    });

    it('reports a missing group', async () => {
      readStatus = 404;
      client.setArgv('alerts', 'acknowledge', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        'Alert group grp_1 was not found in this team.'
      );
    });

    it('uses the team from an explicit --scope over the linked project', async () => {
      mockedGetLinkedProject.mockResolvedValue({
        status: 'linked',
        project: {
          id: 'prj_other',
          name: 'other',
          accountId: 'team_linked',
          updatedAt: Date.now(),
          createdAt: Date.now(),
        },
        org: { id: 'team_linked', slug: 'linked', type: 'team' },
      });
      vi.mocked(getScopeModule.detectExplicitScope).mockReturnValue(true);
      client.setArgv('alerts', 'acknowledge', 'grp_1', '--json');

      // The handlers assert `teamId=team_dummy`, the team from getScope.
      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(1);
    });

    it('shell-quotes the group in suggested commands', async () => {
      readStatus = 404;
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      client.nonInteractive = true;
      client.setArgv('alerts', 'acknowledge', 'grp;rm -rf x');

      await expect(alerts(client)).rejects.toThrow('process.exit called');
      const payload = JSON.parse(client.stdout.getFullOutput());
      const commands = payload.next.map((n: { command: string }) => n.command);
      expect(commands).toContainEqual(
        expect.stringContaining("alerts inspect 'grp;rm -rf x'")
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('emits an agent error payload in non-interactive mode', async () => {
      patchHandler = (_req, res) => apiError(res, 403);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      client.nonInteractive = true;
      client.setArgv('alerts', 'acknowledge', 'grp_1');

      await expect(alerts(client)).rejects.toThrow('process.exit called');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'forbidden',
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
    });
  });

  describe('mute', () => {
    it.each([
      ['create', '1m'],
      ['update', '1m'],
      ['update-and-create', '1m'],
      ['create', 'forever'],
      ['update', 'forever'],
      ['update-and-create', 'forever'],
    ])('starts the duration after a slow approval (%s, %s)', async (phase, duration) => {
      let now = Date.parse('2026-11-25T14:00:00Z');
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      current = v4Group({
        actions:
          phase === 'create'
            ? []
            : [
                {
                  ...mutedAction,
                  expiresAt: now + 75_000,
                  coverage: phase === 'update' ? 'all' : 'partial',
                },
              ],
      });
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        expect(patches).toEqual([]);
        expect(client.stderr.getFullOutput()).toContain(
          duration === 'forever' ? 'until unmuted' : 'for 1m after approval'
        );
        now += 40_000;
        return true;
      });
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', duration);

      expect(await alerts(client)).toBe(0);
      expect(patches.map(patch => patch.body.type)).toEqual(
        phase === 'create'
          ? ['mute']
          : phase === 'update'
            ? ['updateMute']
            : ['updateMute', 'mute']
      );
      const expiresAt = getMuteExpiresAt(
        duration === 'forever' ? null : MINUTE,
        now
      );
      for (const patch of patches) {
        expect(patch.body.expiresAt).toBe(expiresAt);
        if (expiresAt !== null) {
          expect(expiresAt - now).toBeGreaterThanOrEqual(MINUTE);
        }
      }
    });

    it('does not extend an extra rule when the duration moves past its expiry during approval', async () => {
      let now = Date.parse('2026-11-25T14:00:00Z');
      vi.spyOn(Date, 'now').mockImplementation(() => now);
      current = v4Group({
        actions: [
          { ...mutedAction, ruleIds: ['ar_short'], expiresAt: now + 75_000 },
          { ...mutedAction, ruleIds: ['ar_long'], expiresAt: now + 110_000 },
        ],
      });
      client.stdin.isTTY = true;
      vi.spyOn(client.input, 'confirm').mockImplementation(async () => {
        now += 40_000;
        return true;
      });
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', '1m');

      expect(await alerts(client)).toBe(1);
      expect(patches).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        'changed while approval was pending'
      );
    });

    it.each([
      403, 412,
    ])('reports successful updates separately from rejected creation (%s)', async status => {
      current = v4Group({
        actions: [{ ...mutedAction, coverage: 'partial' }],
      });
      patchHandler = (req, res) =>
        req.body.type === 'updateMute'
          ? res.json({
              type: 'updateMute',
              group: v4Group({ revision: 'rev_2' }),
            })
          : apiError(res, status);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      client.nonInteractive = true;
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      await expect(alerts(client)).rejects.toThrow('process.exit called');
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        reason: 'partial_failure',
        retryable: false,
        data: {
          remote: 'none',
          phase: 'mute',
          createMute: 'failed',
          updatedMutes: { succeeded: 2, total: 2 },
        },
      });
      expect(payload.data.total).toBeUndefined();
      expect(payload.message).toContain(
        '2 existing mutes were already updated'
      );
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it.each([
      false,
      true,
    ])('rejects a missing revision before any updates (agent=%s)', async agent => {
      current = v4Group({
        revision: undefined,
        actions: [{ ...mutedAction, coverage: 'partial' }],
      });
      const stopSpinner = vi.spyOn(output, 'stopSpinner');
      const exitSpy = agent
        ? vi.spyOn(process, 'exit').mockImplementation((() => {
            throw new Error('process.exit called');
          }) as never)
        : undefined;
      client.nonInteractive = agent;
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      if (agent) {
        await expect(alerts(client)).rejects.toThrow('process.exit called');
        expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
          reason: 'api_error',
          data: { remote: 'none', createMute: 'not_started' },
        });
        expect(exitSpy).toHaveBeenCalledWith(1);
      } else {
        expect(await alerts(client)).toBe(1);
        expect(client.stderr.getFullOutput()).toContain(
          'did not return a revision'
        );
      }
      expect(patches).toHaveLength(0);
      expect(stopSpinner).toHaveBeenCalled();
    });
    it('mutes for 24 hours by default with If-Match and an idempotency key', async () => {
      const before = Date.now();
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(1);
      const [{ body, headers }] = patches;
      expect(body.type).toBe('mute');
      expect(body.detectionId).toBeUndefined();
      expect(body.expiresAt % 1000).toBe(0);
      expect(body.expiresAt).toBeGreaterThanOrEqual(before + DAY);
      expect(body.expiresAt).toBeLessThanOrEqual(Date.now() + DAY + 1000);
      expect(headers['if-match']).toBe('rev_1');
      expect(headers['idempotency-key']).toEqual(expect.any(String));
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('muted');
      expect(payload.mutes).toEqual([
        { ruleId: 'ar_new', expiresAt: body.expiresAt },
      ]);
    });

    it('keeps a 1m mute inside the API minimum', async () => {
      const before = Date.now();
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        '1m',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches[0].body.expiresAt).toBeGreaterThanOrEqual(
        before + MINUTE + 30 * 1000
      );
    });

    it('mutes forever and for one detection without touching existing mutes', async () => {
      current = v4Group({
        actions: [mutedAction],
        alerts: [{ id: 'al_1', detectionKey: '/api/other_' }],
      });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        'forever',
        '--detection',
        'al_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body)).toEqual([
        { type: 'mute', expiresAt: null, detectionId: 'al_1' },
      ]);
    });

    it('changes the expiry of a fully muted group instead of adding mutes', async () => {
      current = v4Group({ actions: [mutedAction] });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        '7d',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.type)).toEqual(['updateMute']);
      expect(patches[0].body.ruleIds).toEqual(['ar_1', 'ar_2']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('updated');
      expect(payload.mutes[0].expiresAt).toBe(patches[0].body.expiresAt);
    });

    it('shows the new expiry and the updated mutes in the receipt', async () => {
      current = v4Group({ actions: [mutedAction] });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        'forever'
      );

      expect(await alerts(client)).toBe(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('Mute updated');
      expect(out).toMatch(/Until\s+unmuted/);
      expect(out).not.toContain('until unmuted');
      expect(out).toContain('2 existing mutes');
    });

    it('does not shorten a mute that already lasts longer', async () => {
      current = v4Group({ actions: [{ ...mutedAction, expiresAt: null }] });
      client.setArgv('alerts', 'mute', 'grp_1', '--json');

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('unchanged');
      expect(payload.mutes).toEqual([]);
      expect(payload.warnings).toEqual([
        expect.objectContaining({ reason: 'longer_mute_kept' }),
      ]);
      expect(payload.warnings[0].message).toContain(
        '2 existing mutes already last until unmuted'
      );
    });

    it('says the group is already muted when no mute changes', async () => {
      current = v4Group({ actions: [{ ...mutedAction, expiresAt: null }] });
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', '1h');

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain(
        'Alert group grp_1 is already muted for at least that long.'
      );
      expect(out).toContain('alerts unmute grp_1');
      expect(out).not.toContain('Mute updated');
    });

    it('extends shorter mutes and leaves longer ones alone', async () => {
      current = v4Group({
        actions: [
          mutedAction,
          {
            ...mutedAction,
            ruleIds: ['ar_3'],
            expiresAt: Date.now() + 30 * DAY,
          },
        ],
      });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        '7d',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.type)).toEqual(['updateMute']);
      expect(patches[0].body.ruleIds).toEqual(['ar_1', 'ar_2']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('updated');
      expect(payload.warnings).toEqual([
        expect.objectContaining({ reason: 'longer_mute_kept' }),
      ]);
      expect(payload.warnings[0].message).toContain(
        '1 existing mute already lasts until'
      );
    });

    it('does not warn about a mute that ends at the same time', async () => {
      current = v4Group({ actions: [{ ...mutedAction, expiresAt: null }] });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--duration',
        'forever',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('unchanged');
      expect(payload.warnings).toBeUndefined();
    });

    it('updates existing mutes and then mutes the rest of a partly muted group', async () => {
      current = v4Group({
        actions: [{ ...mutedAction, coverage: 'partial' }],
      });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.type)).toEqual(['updateMute', 'mute']);
      expect(patches[1].body.expiresAt).toBe(patches[0].body.expiresAt);
      expect(patches[1].headers['if-match']).toBe('rev_1');
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('muted');
      expect(payload.mutes.map((m: { ruleId: string }) => m.ruleId)).toEqual([
        'ar_1',
        'ar_2',
        'ar_new',
      ]);
    });

    it('says when the new mute of a partly muted group overlaps a longer mute', async () => {
      current = v4Group({
        actions: [{ ...mutedAction, coverage: 'partial', expiresAt: null }],
      });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        '1h',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.type)).toEqual(['mute']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('muted');
      expect(payload.warnings).toEqual([
        expect.objectContaining({ reason: 'longer_mute_kept' }),
      ]);
      expect(payload.warnings[0].message).toContain(
        'The new mute also covers their detections, which stay muted until the longer mutes end.'
      );
    });

    it('does not mention a new mute when a fully muted group keeps a longer mute', async () => {
      current = v4Group({ actions: [{ ...mutedAction, expiresAt: null }] });
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', '1h', '--json');

      expect(await alerts(client)).toBe(0);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.warnings[0].message).not.toContain('The new mute');
    });

    it('reuses the idempotency key when a failed mute is retried', async () => {
      patchHandler = (_req, res) => {
        if (patches.length === 1) {
          return apiError(res, 500);
        }
        res.json({ type: 'mute', group: v4Group(), mutes: [] });
      };
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(2);
      expect(patches[1].headers['idempotency-key']).toBe(
        patches[0].headers['idempotency-key']
      );
    });

    it('asks to check the group before repeating a mute that is still in progress', async () => {
      patchHandler = (_req, res) => apiError(res, 409);
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('still in progress');
      expect(out).toContain('alerts inspect grp_1');
    });

    it('asks to run it again when the group changed', async () => {
      patchHandler = (_req, res) => apiError(res, 412);
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'changed while it was being muted'
      );
    });

    it('rejects a detection that is not in the group before any change', async () => {
      current = v4Group({
        actions: [mutedAction],
        alerts: [{ id: 'al_1', detectionKey: '/api/checkout_5xx_' }],
      });
      client.setArgv('alerts', 'mute', 'grp_1', '--detection', 'al_9');

      expect(await alerts(client)).toBe(2);
      expect(patches).toHaveLength(0);
      const out = client.stderr.getFullOutput();
      expect(out).toContain(
        'The --detection value is not a detection in alert group grp_1.'
      );
      expect(out).not.toContain('al_9');
    });

    it('warns when the detection is already muted', async () => {
      current = v4Group({
        actions: [{ ...mutedAction, expiresAt: null }],
        alerts: [{ id: 'al_1', detectionKey: '/api/checkout_5xx_' }],
      });
      client.setArgv(
        'alerts',
        'mute',
        'grp_1',
        '--detection',
        'al_1',
        '--confirm-name',
        'grp_1',
        '--duration',
        '1h',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.type)).toEqual(['mute']);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.warnings).toEqual([
        expect.objectContaining({ reason: 'already_muted' }),
      ]);
      expect(payload.warnings[0].message).toContain('until it is unmuted');
    });

    it('reports a rate limit instead of waiting it out', async () => {
      patchHandler = (_req, res) => {
        res.setHeader('Retry-After', '60');
        apiError(res, 429);
      };
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toHaveLength(1);
      expect(client.stderr.getFullOutput()).toContain('rate limiting');
    });

    it('reports an unknown outcome to agents', async () => {
      patchHandler = (_req, res) => apiError(res, 409);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      client.nonInteractive = true;
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      await expect(alerts(client)).rejects.toThrow('process.exit called');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'unknown_outcome',
        retryable: false,
        data: { groupId: 'grp_1', remote: 'unknown' },
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('rejects an invalid duration before calling the API', async () => {
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', '30s', '--json');

      expect(await alerts(client)).toBe(2);
      expect(patches).toHaveLength(0);
    });

    it('does not repeat a rejected duration in the error', async () => {
      client.setArgv('alerts', 'mute', 'grp_1', '--duration', 'tok_secret');

      expect(await alerts(client)).toBe(2);
      const out = client.stderr.getFullOutput();
      expect(out).toContain('Invalid --duration.');
      expect(out).not.toContain('tok_secret');
    });

    it('reports a dropped connection as an unknown outcome', async () => {
      patchHandler = req => {
        req.socket.destroy();
      };
      client.setArgv('alerts', 'mute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      const out = client.stderr.getFullOutput();
      expect(out).toContain("Can't confirm whether muting alert group grp_1");
      expect(out).toContain('alerts inspect grp_1');
    });

    it('requires a group', async () => {
      client.setArgv('alerts', 'mute', '--json');

      expect(await alerts(client)).toBe(2);
      expect(patches).toHaveLength(0);
    });
  });

  describe('unmute', () => {
    it('removes every mute created from the group', async () => {
      current = v4Group({ actions: [mutedAction] });
      client.setArgv(
        'alerts',
        'unmute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body)).toEqual([
        { type: 'unmute', ruleIds: ['ar_1', 'ar_2'] },
      ]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.outcome).toBe('unmuted');
      expect(payload.removedRuleIds).toEqual(['ar_1', 'ar_2']);
    });

    it('reports a group without mutes as unchanged', async () => {
      client.setArgv('alerts', 'unmute', 'grp_1', '--json');

      expect(await alerts(client)).toBe(0);
      expect(patches).toHaveLength(0);
      expect(JSON.parse(client.stdout.getFullOutput()).outcome).toBe(
        'unchanged'
      );
    });

    it('sends more than 100 rules in batches', async () => {
      const ruleIds = Array.from({ length: 150 }, (_, i) => `ar_${i}`);
      current = v4Group({ actions: [{ ...mutedAction, ruleIds }] });
      client.setArgv(
        'alerts',
        'unmute',
        'grp_1',
        '--confirm-name',
        'grp_1',
        '--json'
      );

      expect(await alerts(client)).toBe(0);
      expect(patches.map(p => p.body.ruleIds.length)).toEqual([100, 50]);
      expect(
        JSON.parse(client.stdout.getFullOutput()).removedRuleIds
      ).toHaveLength(150);
    });

    it('does not retry a failed batch and reports what was removed', async () => {
      const ruleIds = Array.from({ length: 150 }, (_, i) => `ar_${i}`);
      current = v4Group({ actions: [{ ...mutedAction, ruleIds }] });
      patchHandler = (req, res) => {
        if (patches.length === 1) {
          return res.json({
            type: 'unmute',
            group: v4Group(),
            removedRuleIds: req.body.ruleIds,
          });
        }
        apiError(res, 500);
      };
      client.setArgv('alerts', 'unmute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(patches).toHaveLength(2);
      const out = client.stderr.getFullOutput();
      expect(out).toContain(
        'Removed 100 of 150 mutes on alert group grp_1. 50 unknown.'
      );
      expect(out).toContain('alerts inspect grp_1');
    });

    it('reports a partial unmute to agents', async () => {
      const ruleIds = Array.from({ length: 150 }, (_, i) => `ar_${i}`);
      current = v4Group({ actions: [{ ...mutedAction, ruleIds }] });
      patchHandler = (req, res) => {
        if (patches.length === 1) {
          return res.json({
            type: 'unmute',
            group: v4Group(),
            removedRuleIds: req.body.ruleIds,
          });
        }
        apiError(res, 500);
      };
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('process.exit called');
      }) as never);
      client.nonInteractive = true;
      client.setArgv('alerts', 'unmute', 'grp_1', '--confirm-name', 'grp_1');

      await expect(alerts(client)).rejects.toThrow('process.exit called');
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        reason: 'partial_failure',
        data: { remote: 'unknown', succeeded: 100, total: 150 },
      });
      expect(exitSpy).toHaveBeenCalledWith(1);
    });

    it('explains a 404 from mutes that were already removed', async () => {
      current = v4Group({ actions: [mutedAction] });
      patchHandler = (_req, res) => apiError(res, 404);
      client.setArgv('alerts', 'unmute', 'grp_1', '--confirm-name', 'grp_1');

      expect(await alerts(client)).toBe(1);
      expect(client.stderr.getFullOutput()).toContain(
        'were already removed or have expired'
      );
    });
  });
});

describe('parseMuteDuration', () => {
  it.each([
    ['1h', 60 * MINUTE],
    ['7d', 7 * DAY],
    ['forever', null],
    ['FOREVER', null],
  ])('parses %s', (input, expected) => {
    expect(parseMuteDuration(input)).toEqual({ valid: true, ms: expected });
  });

  it.each(['30s', '366d', 'soon', '60000'])('rejects %s', input => {
    expect(parseMuteDuration(input).valid).toBe(false);
  });
});

describe('getMuteExpiresAt', () => {
  const now = 1_800_000_000_123;

  it('keeps slack inside the API bounds and lands on a whole second', () => {
    expect(getMuteExpiresAt(MINUTE, now)).toBe(1_800_000_091_000);
    expect(getMuteExpiresAt(365 * DAY, now)! - now).toBeLessThan(365 * DAY);
    expect(getMuteExpiresAt(DAY, now)! % 1000).toBe(0);
  });

  it('returns null for forever', () => {
    expect(getMuteExpiresAt(null, now)).toBeNull();
  });
});
