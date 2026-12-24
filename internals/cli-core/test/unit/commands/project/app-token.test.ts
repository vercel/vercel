import { beforeEach, describe, expect, it, vi } from 'vitest';
import projects from '../../../../src/commands/project';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { useProjectList } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('project ls with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    client.cwd = setupTmpDir();
  });

  it('lists the token’s team’s projects', async () => {
    const requests = useProjectList([{ id: 'prj_a', name: 'app-a' }]);
    client.setArgv('project', 'ls');

    const exitCode = await projects(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(requests[0]).toMatchObject({ teamId: 'team_dummy' });
    expect(client.stderr.getFullOutput()).toContain(
      'Fetching projects in team_dummy'
    );
    expect(client.stdout.getFullOutput()).toContain('app-a');
  });

  it('names the team by the slug introspection reports', async () => {
    vi.mocked(introspectToken).mockResolvedValue(
      useAppToken('team_dummy', { slug: 'dummy' })
    );
    useProjectList([{ id: 'prj_a', name: 'app-a' }]);
    client.setArgv('project', 'ls');

    const exitCode = await projects(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Fetching projects in dummy'
    );
    expect(client.stderr.getFullOutput()).not.toContain('team_dummy');
  });
});

describe('project add with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    client.cwd = setupTmpDir();
  });

  it('names the token’s team by its ID', async () => {
    client.scenario.post('/v1/projects', (_req, res) => {
      res.json({ id: 'prj_new', name: 'new-app' });
    });
    client.setArgv('project', 'add', 'new-app');

    const exitCode = await projects(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Success! Project new-app added (team_dummy)'
    );
  });

  it('names the team by the slug introspection reports', async () => {
    vi.mocked(introspectToken).mockResolvedValue(
      useAppToken('team_dummy', { slug: 'dummy' })
    );
    client.scenario.post('/v1/projects', (_req, res) => {
      res.json({ id: 'prj_new', name: 'new-app' });
    });
    client.setArgv('project', 'add', 'new-app');

    const exitCode = await projects(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Success! Project new-app added (dummy)'
    );
  });
});
