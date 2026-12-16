import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import vcr from '../../../../src/commands/vcr';
import * as linkModule from '../../../../src/util/projects/link';
import * as getScopeModule from '../../../../src/util/get-scope';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/get-scope');

const mockedGetLinkedProject = vi.mocked(linkModule.getLinkedProject);
const mockedGetScope = vi.mocked(getScopeModule.default);

let tmpDir: string;

function mockLinkedProject() {
  mockedGetLinkedProject.mockResolvedValue({
    status: 'linked',
    project: {
      id: 'prj_vcr',
      name: 'vcr-project',
      accountId: 'team_dummy',
      updatedAt: Date.now(),
      createdAt: Date.now(),
    },
    org: {
      id: 'team_dummy',
      slug: 'my-team',
      type: 'team',
    },
  } as any);
}

function mockTeamScope() {
  mockedGetScope.mockResolvedValue({
    contextName: 'my-team',
    team: { id: 'team_dummy', slug: 'my-team' } as any,
    user: { id: 'user_dummy' } as any,
  } as any);
}

describe('vcr image rm', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    mockLinkedProject();
    mockTeamScope();
    tmpDir = setupTmpDir('vercel-vcr-image-rm');
    client.cwd = tmpDir;
    client.input.confirm = vi.fn().mockResolvedValue(true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      client.setArgv('vcr', 'image', 'rm', '--help');
      const exitCode = await vcr(client);
      expect(exitCode).toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: 'vcr:image',
        },
      ]);
    });
  });

  it('deletes an image with --yes', async () => {
    client.scenario.delete(
      '/v1/vcr/repository/my-app/images/img_1',
      (req, res) => {
        expect(req.query.projectId).toBe('prj_vcr');
        res.status(202).end();
      }
    );

    client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1', '--yes');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(0);
    expect(client.stderr.getFullOutput()).toContain('deleted');
  });

  it.each([
    ['delete', false],
    ['del', false],
    ['remove', true],
  ])('runs as %s (deprecated: %s)', async (name, deprecated) => {
    client.scenario.delete(
      '/v1/vcr/repository/my-app/images/img_1',
      (_req, res) => {
        res.status(202).end();
      }
    );

    client.setArgv(
      'vcr',
      'image',
      name,
      'my-app',
      'img_1',
      '--confirm-name',
      'img_1'
    );
    expect(await vcr(client)).toBe(0);
    const warning =
      '`vercel vcr image remove` is deprecated. Use `vercel vcr image delete`.';
    if (deprecated) {
      expect(client.stderr.getFullOutput()).toContain(warning);
    } else {
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
    }
  });

  it('shows delete help for the del alias', async () => {
    client.setArgv('vcr', 'image', 'del', '--help');
    expect(await vcr(client)).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('vcr image delete');
  });

  it('tracks subcommand invocation', async () => {
    client.scenario.delete(
      '/v1/vcr/repository/my-app/images/img_1',
      (_req, res) => {
        res.status(202).end();
      }
    );

    client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1', '--yes');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:image',
        value: 'image',
      },
      {
        key: 'flag:yes',
        value: 'TRUE',
      },
      { key: 'approval', value: 'destructive:yes' },
    ]);
  });

  it('prompts for confirmation when --yes is omitted', async () => {
    const confirmMock = vi.fn().mockResolvedValue(false);
    client.input.confirm = confirmMock;

    client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(0);
    expect(confirmMock).toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain('Canceled');
  });

  it('errors when the imageId argument is missing', async () => {
    client.setArgv('vcr', 'image', 'rm', 'my-app');
    const exitCode = await vcr(client);
    expect(exitCode).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('vcr image delete');
  });

  describe('approval', () => {
    let deleted: string[];

    beforeEach(() => {
      deleted = [];
      client.scenario.delete(
        '/v1/vcr/repository/my-app/images/img_1',
        (_req, res) => {
          deleted.push('img_1');
          res.status(202).end();
        }
      );
    });

    const effects = [
      'Deletes image img_1 from repository my-app.',
      'This cannot be undone.',
    ];

    it('shows a person the image before asking', async () => {
      const confirmMock = vi.fn().mockResolvedValue(false);
      client.input.confirm = confirmMock;
      client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1');

      expect(await vcr(client)).toBe(0);
      expect(confirmMock).toHaveBeenCalledWith('Delete image img_1?', false);
      expect(client.stderr.getFullOutput()).toContain(effects[0]);
      expect(deleted).toEqual([]);
    });

    it('needs approval in non-interactive mode, with exit 1 as before', async () => {
      client.nonInteractive = true;
      client.setArgv(
        'vcr',
        'image',
        'rm',
        'my-app',
        'img_1',
        '--non-interactive'
      );

      expect(await vcr(client)).toBe(1);
      expect(deleted).toEqual([]);
      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload).toMatchObject({
        status: 'error',
        reason: 'confirmation_required',
        next: [
          {
            command:
              'vercel vcr image rm my-app img_1 --non-interactive --confirm-name img_1',
          },
        ],
      });
      expect(payload.next[0].command).not.toContain('--yes');
    });

    it('keeps --yes working for scripts, with a deprecation warning', async () => {
      client.stdin.isTTY = false;
      client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1', '--yes');

      expect(await vcr(client)).toBe(0);
      expect(deleted).toEqual(['img_1']);
      expect(client.stderr.getFullOutput()).toContain(
        '--yes is deprecated for this command. Use --confirm-name img_1.'
      );
    });

    it.each([
      ['y', ['img_1']],
      ['n', []],
    ])('keeps reading a piped %s', async (answer, expected) => {
      client.stdin.isTTY = false;
      client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1');
      const exitCode = vcr(client);

      await expect(client.stderr).toOutput('Delete image img_1? (y/N)');
      client.stdin.write(`${answer}\n`);

      expect(await exitCode).toBe(0);
      expect(deleted).toEqual(expected);
    });

    it.each([
      [[]],
      [['--yes']],
    ])('stops an agent passing %j, naming the command to run', async flags => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('vcr', 'image', 'rm', 'my-app', 'img_1', ...flags);

      expect(await vcr(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'action_required',
        reason: 'confirmation_required',
        userActionRequired: true,
        data: {
          consequence: 'destructive',
          kind: 'delete',
          noun: 'image',
          target: 'img_1',
          effects,
        },
        next: [
          { command: 'vercel vcr image rm my-app img_1 --confirm-name img_1' },
        ],
      });
    });

    it('deletes the image for an agent with --confirm-name', async () => {
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv(
        'vcr',
        'image',
        'rm',
        'my-app',
        'img_1',
        '--confirm-name',
        'img_1'
      );

      expect(await vcr(client)).toBe(0);
      expect(deleted).toEqual(['img_1']);
    });

    it('deletes nothing when --confirm-name names another image', async () => {
      client.setArgv(
        'vcr',
        'image',
        'rm',
        'my-app',
        'img_1',
        '--confirm-name',
        'img_2'
      );

      expect(await vcr(client)).toBe(2);
      expect(deleted).toEqual([]);
      expect(client.stderr.getFullOutput()).toContain(
        '--confirm-name is "img_2", not the image ID "img_1". Nothing was changed.'
      );
    });

    it('tracks the approval and redacts --confirm-name', async () => {
      client.setArgv(
        'vcr',
        'image',
        'rm',
        'my-app',
        'img_1',
        '--confirm-name',
        'img_1'
      );

      expect(await vcr(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:image', value: 'image' },
        { key: 'option:confirm-name', value: '[REDACTED]' },
        { key: 'approval', value: 'destructive:approved' },
      ]);
    });
  });
});
