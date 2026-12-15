import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import {
  runFlags,
  SAVED_TEAM,
  saveCurrentTeam,
} from '../../../src/saved-team.ts';
import { projectStatus } from './setup.ts';

// `vercel project delete <name> --yes` without a terminal
// (src/commands/project/rm.ts): `--yes` skips typing the name only when the
// team is explicit: named by `--scope`, by a matching `VERCEL_ORG_ID`, or the
// user's only team. A saved team doesn't count, so these runs read the saved
// team (`SAVED_TEAM`). `--yes` is deprecated for people in favor of
// `--confirm-name <NAME>`, and an agent must use `--confirm-name`. Ports
// test/unit/commands/project/rm.test.ts.

describe('project delete --yes without a terminal', () => {
  test('deletes with --yes and --scope', async ({ login, cli, api }) => {
    const name = uniqueName('delete-scope');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });

    // The fixture's default `--scope` names the team.
    const r = await cli.run(['project', 'delete', name, '--yes'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('To confirm');
    expect(r.stderr).toContain(
      `--yes is deprecated for this command. Use --confirm-name ${name}.`
    );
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
      { key: 'flag:yes', value: 'TRUE' },
    ]);
    await expect.poll(() => projectStatus(api, project.id)).toBe(404);
  });

  test.for([
    [['--scope', '']],
    [['--scope=']],
  ])('refuses --yes with an empty %j', async ([scopeArgs], {
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-empty-scope');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(
      ['project', 'delete', name, '--yes', ...(scopeArgs ?? [])],
      SAVED_TEAM
    );
    expect(r.exitCode, r.stderr).toBe(2);
    // An empty `--scope` names no team.
    expect(r.stderr).toContain(
      `Can't delete project ${name} without a team in non-interactive mode.`
    );
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('deletes with --yes when VERCEL_ORG_ID names the team', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-org-id');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--yes'], {
      ...SAVED_TEAM,
      env: { VERCEL_ORG_ID: team.id },
    });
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

  test('deletes with --yes when the user has only one team', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-one-team');
    const { team, project } = await login({ project: { name } });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--yes'], SAVED_TEAM);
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

  test('refuses --yes without a team when the user has several', async ({
    login,
    cli,
    api,
    proxy,
  }) => {
    const name = uniqueName('delete-no-team');
    const { team, project } = await login({
      project: { name },
      teams: [{ prefix: 'other' }],
    });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--yes'], SAVED_TEAM);
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      `Can't delete project ${name} without a team in non-interactive mode.`
    );
    expect(r.stderr).toContain(
      `  Once a person approves, run:\n    vercel project delete ${name} ${runFlags(cli, proxy)} --confirm-name ${name} --scope <TEAM>\n`
    );
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('refuses --yes when VERCEL_ORG_ID names another team', async ({
    login,
    cli,
    api,
  }) => {
    const name = uniqueName('delete-org-mismatch');
    const {
      team,
      project,
      teams: [other],
    } = await login({ project: { name }, teams: [{ prefix: 'other' }] });
    await saveCurrentTeam(cli, team);

    const r = await cli.run(['project', 'delete', name, '--yes'], {
      ...SAVED_TEAM,
      env: { VERCEL_ORG_ID: other.id },
    });
    expect(r.exitCode, r.stderr).toBe(2);
    expect(r.stderr).toContain(
      `Can't delete project ${name} without a team in non-interactive mode.`
    );
    expectApiWrites(r, []);
    expect(await projectStatus(api, project.id)).toBe(200);
  });

  test('deletes in the VERCEL_ORG_ID team for an agent', async ({
    login,
    cli,
    api,
    seed,
  }) => {
    const {
      teams: [agentTeam],
    } = await login({ teams: [{ prefix: 'agent' }] });
    const name = uniqueName('delete-agent');
    const project = await seed.project({ team: agentTeam, name });

    // An agent ignores the saved team; the team comes from VERCEL_ORG_ID. An
    // agent's `--yes` doesn't approve the delete, so it passes --confirm-name.
    const r = await cli.run(
      ['project', 'delete', name, '--confirm-name', name],
      {
        scope: null,
        env: { CLAUDECODE: '1', VERCEL_ORG_ID: agentTeam.id },
      }
    );
    expect(r.exitCode, r.stderr).toBe(0);
    expectApiWrites(r, [
      {
        method: 'DELETE',
        path: '/v2/projects/:name',
        params: { name },
        query: { teamId: agentTeam.id },
      },
    ]);
    await expect
      .poll(
        async () =>
          (await api.raw(`/v9/projects/${project.id}?teamId=${agentTeam.id}`))
            .status
      )
      .toBe(404);
  });
});
