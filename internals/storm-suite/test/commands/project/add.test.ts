import { describe } from 'vitest';
import { uniqueName } from '../../../src/names.ts';
import { expectApiWrites } from '../../../src/requests.ts';
import {
  expectTelemetryEvents,
  TELEMETRY_DEBUG_ENV,
  withoutTelemetry,
} from '../../../src/telemetry.ts';
import { expect, test } from '../../../src/test.ts';
import type { ApiProject } from './setup.ts';

// `vercel project create`, and its deprecated name `project add`
// (src/commands/project/add.ts). It takes the name as an argument and doesn't
// prompt, so no --yes is needed. Ports test/unit/commands/project/add.test.ts.

const DEPRECATED =
  '`vercel project add` is deprecated. Use `vercel project create`.';

describe('project create', () => {
  test('--help records the flag under the name typed', async ({
    login,
    cli,
  }) => {
    await login();
    const r = await cli.run(['project', 'add', '--help'], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stdout).toContain('vercel project create <name>');
    expectApiWrites(r, []);
    expectTelemetryEvents(r, [{ key: 'flag:help', value: 'project:add' }]);
  });

  test('creates the project on the server', async ({ login, cli, api }) => {
    const { team } = await login();
    const name = uniqueName('created');
    const r = await cli.run(['project', 'create', name], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(withoutTelemetry(r.stderr)).toMatch(
      new RegExp(`Success! Project ${name} added \\(${team.slug}\\) \\[`)
    );
    expect(r.stderr).not.toContain('is deprecated');
    expectApiWrites(r, [
      {
        method: 'POST',
        path: '/v1/projects',
        query: { teamId: team.id },
        body: { name },
      },
    ]);
    const project = await api<ApiProject>(`/v9/projects/${name}`);
    expect(project.name).toBe(name);
    expect(project.accountId).toBe(team.id);
    expectTelemetryEvents(r, [
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'output:project-id', value: project.id },
    ]);
  });

  test('still creates as project add, with a deprecation warning', async ({
    login,
    cli,
    api,
  }) => {
    const { team } = await login();
    const name = uniqueName('added');
    const r = await cli.run(['project', 'add', name], {
      env: TELEMETRY_DEBUG_ENV,
    });
    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain(DEPRECATED);
    expect(r.stderr).toContain(`Success! Project ${name} added (${team.slug})`);
    expectApiWrites(r, [
      { method: 'POST', path: '/v1/projects', body: { name } },
    ]);
    const project = await api<ApiProject>(`/v9/projects/${name}`);
    expect(project.accountId).toBe(team.id);
    expectTelemetryEvents(r, [
      { key: 'subcommand:create', value: 'add' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'output:project-id', value: project.id },
    ]);
  });
});
