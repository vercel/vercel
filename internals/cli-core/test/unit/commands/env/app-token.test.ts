import { beforeEach, describe, expect, it, vi } from 'vitest';
import env from '../../../../src/commands/env';
import { introspectToken } from '../../../../src/util/introspect-token';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { useAppToken } from '../../../mocks/app-token';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';

vi.mock('../../../../src/util/introspect-token', () => ({
  introspectToken: vi.fn(),
}));

describe('env with an app token that cannot read its team', () => {
  beforeEach(() => {
    useTeams('team_dummy', { failNoAccess: true });
    vi.mocked(introspectToken).mockResolvedValue(useAppToken('team_dummy'));
    useProject(
      {
        ...defaultProject,
        id: 'vercel-env-ls',
        name: 'vercel-env-ls',
        accountId: 'team_dummy',
      },
      [
        {
          id: 'env_preview_url',
          key: 'PREVIEW_URL',
          value: 'preview.example',
          type: 'encrypted',
          target: ['preview'],
          createdAt: 1557241361455,
        },
      ]
    );
    client.cwd = setupUnitFixture('commands/env/vercel-env-ls');
  });

  it('lists the linked project’s variables, naming the team by its ID', async () => {
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stdout.getFullOutput()).toContain('PREVIEW_URL');
    expect(client.stderr.getFullOutput()).toContain('team_dummy/vercel-env-ls');
  });

  it('names the team by the slug introspection reports', async () => {
    vi.mocked(introspectToken).mockResolvedValue(
      useAppToken('team_dummy', { slug: 'dummy' })
    );
    client.setArgv('env', 'ls');

    const exitCode = await env(client);

    expect(exitCode, client.stderr.getFullOutput()).toEqual(0);
    expect(client.stderr.getFullOutput()).toContain('dummy/vercel-env-ls');
    expect(client.stderr.getFullOutput()).not.toContain('team_dummy/');
  });
});
