import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import alerts from '../../../../src/commands/alerts';
import monitors from '../../../../src/commands/monitors';
import * as link from '../../../../src/util/projects/link';
import getScope from '../../../../src/util/get-scope';
import getProject from '../../../../src/util/projects/get-project-by-id-or-name';

vi.mock('../../../../src/util/projects/link');
vi.mock('../../../../src/util/projects/get-project-by-id-or-name');
vi.mock('../../../../src/util/get-scope', async importOriginal => ({
  ...(await importOriginal<typeof import('../../../../src/util/get-scope')>()),
  default: vi.fn(),
}));

describe.each([
  { name: 'alerts', run: alerts, path: '/alerts/v3/groups', key: 'groups' },
  {
    name: 'monitors',
    run: monitors,
    path: '/alerts/v3/monitors',
    key: 'monitors',
  },
])('$name linked-project defaults', ({ name, run, path, key }) => {
  let query: Record<string, unknown> | undefined;

  beforeEach(() => {
    vi.clearAllMocks();
    client.reset();
    query = undefined;
    vi.mocked(link.getLinkedProject).mockResolvedValue({
      status: 'linked',
      project: {
        id: 'prj_linked',
        name: 'linked-project',
        accountId: 'team_linked',
        createdAt: 0,
        updatedAt: 0,
      },
      org: { id: 'team_linked', slug: 'linked-team', type: 'team' },
    });
    vi.mocked(getScope).mockResolvedValue({
      team: { id: 'team_linked', slug: 'linked-team' },
      user: { id: 'user_dummy' },
      app: null,
      contextName: 'linked-team',
    } as any);
    client.scenario.get(path, (req, res) => {
      query = req.query;
      res.json({ [key]: [], pagination: { next: null } });
    });
  });

  it.each([
    'link',
    'flag',
    'config',
  ])('retains the project filter with team scope from %s', async source => {
    if (source === 'config') client.localConfig = { scope: 'linked-team' };
    client.setArgv(
      name,
      ...(source === 'flag' ? ['--scope', 'linked-team'] : []),
      '--json'
    );

    expect(await run(client)).toBe(0);
    expect(query).toMatchObject({
      teamId: 'team_linked',
      projectId: 'prj_linked',
    });
  });

  it.each([
    'flag',
    'config',
  ])('handles a different team from %s by command', async source => {
    vi.mocked(getScope).mockResolvedValue({
      team: { id: 'team_other', slug: 'other-team' },
      user: { id: 'user_dummy' },
      app: null,
      contextName: 'other-team',
    } as any);
    if (source === 'config') client.localConfig = { scope: 'other-team' };
    client.setArgv(
      name,
      ...(source === 'flag' ? ['--scope', 'other-team'] : []),
      '--json'
    );

    if (name === 'monitors') {
      // monitors predates the alerts guard: an explicit --scope lists that
      // team's monitors instead of refusing.
      expect(await run(client)).toBe(0);
      expect(query).toMatchObject({ teamId: 'team_other' });
      expect(query?.projectId).toBeUndefined();
      return;
    }

    expect(await run(client)).toBe(2);
    expect(query).toBeUndefined();
    expect(JSON.parse(client.stdout.getFullOutput()).error.code).toBe(
      'INVALID_ARGUMENTS'
    );
  });

  it('only drops the project filter with --all', async () => {
    client.setArgv(name, '--scope', 'linked-team', '--all', '--json');

    expect(await run(client)).toBe(0);
    expect(query?.teamId).toBe('team_linked');
    expect(query?.projectId).toBeUndefined();
  });

  it('honors an explicit --project in the selected team', async () => {
    vi.mocked(getProject).mockResolvedValue({
      id: 'prj_explicit',
      name: 'explicit-project',
    } as any);
    client.setArgv(
      name,
      '--scope',
      'linked-team',
      '--project',
      'explicit-project',
      '--json'
    );

    expect(await run(client)).toBe(0);
    expect(query?.projectId).toBe('prj_explicit');
    expect(getProject).toHaveBeenCalledWith(
      client,
      'explicit-project',
      'team_linked'
    );
  });
});
