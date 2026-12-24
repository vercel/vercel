import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import {
  runFlags,
  SAVED_TEAM,
  saveCurrentTeam,
} from '../../../src/saved-team.ts';
import { projectStatus } from './setup.ts';

// `vercel project delete <name>` (src/commands/project/rm.ts) at a terminal:
// the type-the-name confirmation and the refusals on a terminal. The runs
// without a terminal are in rm-non-interactive.test.ts and rm-yes.test.ts.
// Ports test/unit/commands/project/rm.test.ts.

describe('project delete at a terminal', () => {
  test('--help records the flag under the name typed', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'rm', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project delete <name>');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project:rm' }]);
  });

  test('deletes the project after typing its name', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete');
    const { team, project } = await login({ project: { name } });

    const r = await cli.interact(
      ['project', 'delete', name],
      { terminal: true, env: TELEMETRY_DEBUG_ENV },
      async session => {
        await session.waitFor(`To confirm, type the project name "${name}":`);
        session.type(name);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    const stderr = withoutTelemetry(r.stderr);
    expect(stderr).toContain(`  Project         ${team.slug}/${name}`);
    expect(stderr).toContain(
      '  Deletes the project and all of its deployments.\n  This cannot be undone.'
    );
    expect(stderr).toContain(`✓ Deleted         ${name}`);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/projects/:name',
        params: { name },
        query: { teamId: team.id },
      },
    ]);
    expectTelemetryEvents(r, [
      { key: 'subcommand:delete', value: 'delete' },
      { key: 'argument:name', value: '[REDACTED]' },
    ]);
    await expect.poll(() => projectStatus(api, project.id)).toBe(404);
  });

  test('deletes nothing when the typed name does not match', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('keep');
    const { project } = await login({ project: { name } });

    const r = await cli.interact(
      ['project', 'delete', name],
      { terminal: true },
      async session => {
        await session.waitFor(`To confirm, type the project name "${name}":`);
        session.type('test');
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(130);
    expect(r.stderr).toContain('Canceled. Nothing was changed.');
    expect(r.stderr).not.toContain('Deleted');
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('still asks for the name with --yes when the team is not explicit', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-yes');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });
    await saveCurrentTeam(cli, team);

    const r = await cli.interact(
      ['project', 'delete', name, '--yes'],
      { ...SAVED_TEAM, terminal: true },
      async session => {
        await session.waitFor(`To confirm, type the project name "${name}":`);
        session.type(name);
        session.press('enter');
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/projects/:name',
        params: { name },
        query: { teamId: team.id },
      },
    ]);
    await expect.poll(() => projectStatus(api, project.id)).toBe(404);
  });

  test('refuses --non-interactive without approval, naming --scope with several teams', async ({
    login,
    cli,
    api,
    proxy,
  }) => {
    const name = uniqueName('refuse');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--non-interactive'], {
      ...SAVED_TEAM,
      terminal: true,
    });
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as {
      status: string;
      reason: string;
      userActionRequired: boolean;
      next: { command: string }[];
    };
    expect(payload).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
    });
    // Several teams and none named, so the approval alone would fail next.
    // The command keeps the run's other flags.
    expect(payload.next[0]?.command).toBe(
      `vercel project delete ${name} --non-interactive ${runFlags(cli, proxy)} --confirm-name ${name} --scope <TEAM>`
    );
    expect(r.stderr).not.toContain('Are you sure?');
    expect(r.stderr).not.toContain('To confirm');
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('suggests only --confirm-name when the user has one team', async ({
    login,
    cli,
    proxy,
  }) => {
    const name = uniqueName('refuse-one');
    const { team } = await login({ project: { name } });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--non-interactive'], {
      ...SAVED_TEAM,
      terminal: true,
    });
    expect(r.exitCode, r.stderr).toBe(2);
    const payload = JSON.parse(r.stdout) as { next: { command: string }[] };
    expect(payload.next[0]?.command).toBe(
      `vercel project delete ${name} --non-interactive ${runFlags(cli, proxy)} --confirm-name ${name}`
    );
    expectApiWrites(r, []);
  });
});
