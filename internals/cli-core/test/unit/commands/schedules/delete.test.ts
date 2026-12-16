import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import schedules from '../../../../src/commands/schedules';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import {
  useDeleteSchedule,
  useScheduleMutationError,
} from '../../../mocks/schedules';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

describe('schedules delete', () => {
  beforeEach(() => {
    process.env.VERCEL_SCHEDULE_BASE_URL = client.apiUrl;
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'schedules-test-project',
      name: 'schedules-test',
      accountId: 'team_dummy',
    });
    client.cwd = setupUnitFixture('commands/schedules');
  });

  afterEach(() => {
    delete process.env.VERCEL_SCHEDULE_BASE_URL;
    vi.restoreAllMocks();
  });

  it('confirms and deletes from the default namespace', async () => {
    let request;
    useDeleteSchedule('daily-cleanup', value => (request = value));
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(true);
    client.setArgv('schedules', 'delete', 'daily-cleanup');

    await expect(schedules(client)).resolves.toBe(0);
    expect(confirm).toHaveBeenCalledWith(
      'Delete schedule daily-cleanup?',
      false
    );
    expect(client.stderr.getFullOutput()).toContain(
      'Deletes schedule default/daily-cleanup. It stops running.'
    );
    expect(request).toMatchObject({
      query: {
        namespace: 'default',
        projectId: 'schedules-test-project',
        teamId: 'team_dummy',
      },
    });
    expect(client.stderr.getFullOutput()).toContain(
      'Deleted schedule default/daily-cleanup.'
    );
  });

  it('supports namespace, --confirm-name, and JSON output', async () => {
    let request;
    useDeleteSchedule('daily-cleanup', value => (request = value));
    const confirm = vi.spyOn(client.input, 'confirm');
    client.setArgv(
      'schedules',
      'delete',
      'daily-cleanup',
      '--namespace',
      'jobs',
      '--confirm-name',
      'daily-cleanup',
      '--json'
    );

    await expect(schedules(client)).resolves.toBe(0);
    expect(confirm).not.toHaveBeenCalled();
    expect(request).toMatchObject({ query: { namespace: 'jobs' } });
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      deleted: true,
      name: 'daily-cleanup',
      namespace: 'jobs',
      scheduleId: 'sch_test',
    });
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:delete', value: 'delete' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'option:namespace', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('puts the --yes deprecation in the JSON result', async () => {
    useDeleteSchedule('daily-cleanup');
    client.setArgv('schedules', 'delete', 'daily-cleanup', '--yes', '--json');

    await expect(schedules(client)).resolves.toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      deleted: true,
      warnings: [
        {
          reason: 'deprecated',
          message:
            '--yes is deprecated for this command. Use --confirm-name daily-cleanup.',
        },
      ],
    });
  });

  it('keeps --yes working for scripts, with a deprecation warning', async () => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.stdin.isTTY = false;
    client.setArgv('schedules', 'delete', 'daily-cleanup', '--yes');

    await expect(schedules(client)).resolves.toBe(0);
    expect(deleted).toBe(true);
    expect(client.stderr.getFullOutput()).toContain(
      '--yes is deprecated for this command. Use --confirm-name daily-cleanup.'
    );
  });

  it.each([
    ['y', true],
    ['n', false],
  ])('keeps reading a piped %s', async (answer, expected) => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.stdin.isTTY = false;
    client.setArgv('schedules', 'delete', 'daily-cleanup');
    const exitCode = schedules(client);

    await expect(client.stderr).toOutput(
      'Delete schedule daily-cleanup? (y/N)'
    );
    client.stdin.write(`${answer}\n`);

    await expect(exitCode).resolves.toBe(0);
    expect(deleted).toBe(expected);
  });

  it.each([
    [[]],
    [['--yes']],
  ])('stops an agent passing %j, naming the command to run', async flags => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.isAgent = true;
    client.nonInteractive = true;
    client.setArgv(
      'schedules',
      'delete',
      'daily-cleanup',
      '--namespace',
      'jobs',
      ...flags
    );

    await expect(schedules(client)).resolves.toBe(2);
    expect(deleted).toBe(false);
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
      data: {
        consequence: 'destructive',
        kind: 'delete',
        noun: 'schedule',
        target: 'daily-cleanup',
        effects: [
          'Deletes schedule jobs/daily-cleanup. It stops running.',
          'This cannot be undone.',
        ],
      },
      next: [
        {
          command:
            'vercel schedules delete daily-cleanup --namespace jobs --confirm-name daily-cleanup',
        },
      ],
    });
  });

  it('deletes the schedule for an agent with --confirm-name', async () => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.isAgent = true;
    client.nonInteractive = true;
    client.setArgv(
      'schedules',
      'delete',
      'daily-cleanup',
      '--confirm-name',
      'daily-cleanup'
    );

    await expect(schedules(client)).resolves.toBe(0);
    expect(deleted).toBe(true);
  });

  it('deletes nothing when --confirm-name names another schedule', async () => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.setArgv(
      'schedules',
      'delete',
      'daily-cleanup',
      '--confirm-name',
      'weekly-report'
    );

    await expect(schedules(client)).resolves.toBe(2);
    expect(deleted).toBe(false);
    expect(client.stderr.getFullOutput()).toContain(
      '--confirm-name is "weekly-report", not the schedule name "daily-cleanup". Nothing was changed.'
    );
  });

  it('cancels without deleting', async () => {
    const confirm = vi.spyOn(client.input, 'confirm').mockResolvedValue(false);
    client.setArgv('schedules', 'delete', 'daily-cleanup');

    await expect(schedules(client)).resolves.toBe(0);
    expect(confirm).toHaveBeenCalledOnce();
    expect(client.stderr.getFullOutput()).toContain('Canceled');
  });

  it('needs approval in non-interactive mode, with exit 1 as before', async () => {
    let deleted = false;
    useDeleteSchedule('daily-cleanup', () => (deleted = true));
    client.nonInteractive = true;
    client.setArgv('schedules', 'delete', 'daily-cleanup', '--non-interactive');

    await expect(schedules(client)).resolves.toBe(1);
    expect(deleted).toBe(false);
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'confirmation_required',
      next: [
        {
          command:
            'vercel schedules delete daily-cleanup --non-interactive --confirm-name daily-cleanup',
        },
      ],
    });
    expect(payload.next[0].command).not.toContain('--yes');
  });

  it('writes a bounded success payload in non-interactive mode', async () => {
    useDeleteSchedule('daily-cleanup');
    client.nonInteractive = true;
    client.setArgv(
      'schedules',
      'delete',
      'daily-cleanup',
      '--confirm-name',
      'daily-cleanup'
    );

    await expect(schedules(client)).resolves.toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      status: 'ok',
      deleted: {
        name: 'daily-cleanup',
        namespace: 'default',
        scheduleId: 'sch_test',
      },
      message: 'Deleted schedule default/daily-cleanup.',
    });
  });

  it('maps a missing schedule to the shared not-found error', async () => {
    useScheduleMutationError(
      'delete',
      'missing',
      404,
      'not_found',
      'Schedule not found'
    );
    client.setArgv('schedules', 'delete', 'missing', '--yes');

    await expect(schedules(client)).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Schedule not found: default/missing.'
    );
  });

  it('explains that static schedules cannot be deleted', async () => {
    useScheduleMutationError(
      'delete',
      'daily-cleanup',
      409,
      'static_schedule',
      'Static schedules cannot be updated or deleted. Enable or disable them instead.'
    );
    client.setArgv('schedules', 'delete', 'daily-cleanup', '--yes');

    await expect(schedules(client)).resolves.toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      "Static schedule default/daily-cleanup can't be updated or deleted. Enable or disable it instead."
    );
  });

  it('omits --yes from static-schedule recovery commands', async () => {
    useScheduleMutationError(
      'delete',
      'daily-cleanup',
      409,
      'static_schedule',
      'Static schedules cannot be updated or deleted. Enable or disable them instead.'
    );
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
      throw new Error('process.exit called');
    }) as never);
    client.nonInteractive = true;
    client.setArgv('schedules', 'delete', 'daily-cleanup', '--yes');

    await expect(schedules(client)).rejects.toThrow('process.exit called');
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'static_schedule',
      next: [
        {
          command: 'vercel schedules enable daily-cleanup --namespace default',
          when: 'Enable the static schedule',
        },
        {
          command: 'vercel schedules disable daily-cleanup --namespace default',
          when: 'Disable the static schedule',
        },
      ],
    });
    expect(exitSpy).toHaveBeenCalledWith(1);
  });
});
