import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import {
  createProjectNames,
  MAX_PROJECT_LOOKUPS,
} from '../../../../src/commands/logs/project-names';

/** Names every project `name-<id>` and records each lookup. */
function useProjects() {
  const lookups: Array<{ id: string; teamId: unknown }> = [];
  client.scenario.get('/v9/projects/:id', (req, res) => {
    lookups.push({ id: req.params.id, teamId: req.query.teamId });
    if (req.params.id === 'prj_broken') {
      res.status(500).json({ error: { code: 'internal_server_error' } });
      return;
    }
    if (req.params.id === 'prj_evil') {
      res.json({ id: req.params.id, name: 'evil\nname\u001b[31m' });
      return;
    }
    res.json({ id: req.params.id, name: `name-${req.params.id}` });
  });
  return lookups;
}

function events(...projectIds: Array<string | null>) {
  return projectIds.map(projectId => ({ projectId }));
}

describe('logs project names', () => {
  it('looks up each project once across pages, in the team', async () => {
    const lookups = useProjects();
    const names = createProjectNames(client, 'team_dummy');

    await names.load(events('prj_a', 'prj_b', 'prj_a'));
    await names.load(events('prj_b', 'prj_c'));

    expect(lookups.map(lookup => lookup.id).sort()).toEqual([
      'prj_a',
      'prj_b',
      'prj_c',
    ]);
    expect(lookups.every(lookup => lookup.teamId === 'team_dummy')).toBe(true);
    expect(names.label({ projectId: 'prj_a' })).toBe('name-prj_a');
    expect(names.label({ projectId: 'prj_c' })).toBe('name-prj_c');
  });

  it('labels a project with its ID when the lookup fails, without retrying', async () => {
    const lookups = useProjects();
    const names = createProjectNames(client, 'team_dummy');

    await names.load(events('prj_broken'));
    await names.load(events('prj_broken'));

    expect(lookups).toHaveLength(1);
    expect(names.label({ projectId: 'prj_broken' })).toBe('prj_broken');
  });

  it('sanitizes ANSI sequences and newlines from API project names', async () => {
    useProjects();
    const names = createProjectNames(client, 'team_dummy');

    await names.load(events('prj_evil'));

    expect(names.label({ projectId: 'prj_evil' })).toBe('evil\\nname');
  });

  it('labels a record without a project as empty and looks nothing up', async () => {
    const lookups = useProjects();
    const names = createProjectNames(client, 'team_dummy');

    await names.load(events(null, ''));

    expect(lookups).toHaveLength(0);
    expect(names.label({ projectId: null })).toBe('');
  });

  it('stops looking projects up at the limit and labels the rest with their IDs', async () => {
    const lookups = useProjects();
    const names = createProjectNames(client, 'team_dummy');
    const ids = Array.from(
      { length: MAX_PROJECT_LOOKUPS + 5 },
      (_, index) => `prj_${index}`
    );

    await names.load(events(...ids.slice(0, 60)));
    await names.load(events(...ids));

    expect(lookups).toHaveLength(MAX_PROJECT_LOOKUPS);
    expect(names.label({ projectId: 'prj_0' })).toBe('name-prj_0');
    expect(names.label({ projectId: `prj_${MAX_PROJECT_LOOKUPS - 1}` })).toBe(
      `name-prj_${MAX_PROJECT_LOOKUPS - 1}`
    );
    expect(names.label({ projectId: `prj_${MAX_PROJECT_LOOKUPS}` })).toBe(
      `prj_${MAX_PROJECT_LOOKUPS}`
    );
  });
});
