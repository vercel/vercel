import { describe, expect, it } from 'vitest';
import type { Project } from '@vercel-internals/types';
import {
  IncompleteProjectListError,
  listAllProjects,
  PROJECTS_MAX_PAGES,
  type ProjectsPage,
} from '../../../../src/util/projects/list-all-projects';

const project = (id: string, updatedAt: number) =>
  ({ id, name: id, updatedAt }) as Project;

/** Pages `projects` the way the API does, `size` projects for each page. */
function api(projects: Project[], size: number) {
  const untils: Array<number | undefined> = [];
  const fetchPage = async (
    until: number | undefined
  ): Promise<ProjectsPage> => {
    untils.push(until);
    const page = [...projects]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .filter(p => until === undefined || p.updatedAt < until)
      .slice(0, size);
    return {
      projects: page,
      pagination: {
        next: page.length === size ? page[page.length - 1].updatedAt : null,
      },
    };
  };
  return { fetchPage, untils };
}

describe('listAllProjects', () => {
  it('returns one page with one request', async () => {
    const { fetchPage, untils } = api([project('a', 3), project('b', 2)], 5);

    const projects = await listAllProjects(fetchPage);

    expect(projects.map(p => p.id)).toEqual(['a', 'b']);
    expect(untils).toEqual([undefined]);
  });

  it('reads each later page from the last update time, then the newest page again', async () => {
    const all = [5, 4, 3, 2, 1].map(time => project(`p${time}`, time));
    const { fetchPage, untils } = api(all, 2);

    const projects = await listAllProjects(fetchPage);

    expect(projects.map(p => p.id)).toEqual(['p5', 'p4', 'p3', 'p2', 'p1']);
    expect(untils).toEqual([undefined, 5, 4, 3, 2, undefined]);
  });

  it('puts a project that changed during the run first', async () => {
    const all = [5, 4, 3, 2, 1].map(time => project(`p${time}`, time));
    const { fetchPage } = api(all, 2);
    let requests = 0;

    const projects = await listAllProjects(until => {
      // After the first request, an update moves `p1` to the start.
      if (++requests === 2) {
        all[4].updatedAt = 9;
      }
      return fetchPage(until);
    });

    expect(projects.map(p => p.id)).toEqual(['p1', 'p5', 'p4', 'p3', 'p2']);
  });

  it('fails when a full page of projects has one update time', async () => {
    const all = ['a', 'b', 'c', 'd', 'e'].map(id => project(id, 7));
    const { fetchPage } = api(all, 2);

    await expect(listAllProjects(fetchPage)).rejects.toMatchObject({
      name: 'IncompleteProjectListError',
      kind: 'same-update-time',
      rowsFetched: 2,
    });
  });

  it.each([
    ['null', null],
    ['0', 0],
    ['a string', '5'],
    ['NaN', Number.NaN],
  ])('fails when a project on a full page has %s for its update time', async (_case, updatedAt) => {
    const all = [5, 4, 3, 2, 1].map(time => project(`p${time}`, time));
    const { fetchPage, untils } = api(all, 2);

    const error = await listAllProjects(async until => {
      const page = await fetchPage(until);
      if (until === undefined) {
        (page.projects[1] as { updatedAt: unknown }).updatedAt = updatedAt;
      }
      return page;
    }).catch(thrown => thrown);

    expect(error).toBeInstanceOf(IncompleteProjectListError);
    expect(error).toMatchObject({ kind: 'no-update-time', rowsFetched: 2 });
    // It does not go on from a time that it made up.
    expect(untils).toEqual([undefined]);
  });

  it('takes any update time on the last page, which gives no next page', async () => {
    const { fetchPage } = api([project('a', 3), project('b', 0)], 5);

    const projects = await listAllProjects(fetchPage);

    expect(projects.map(p => p.id)).toEqual(['a', 'b']);
  });

  it('fails when the API does not return an older page', async () => {
    // This API does not apply `until`: each answer is the newest page.
    const all = [5, 4, 3, 2, 1].map(time => project(`p${time}`, time));
    const { fetchPage } = api(all, 2);

    const error = await listAllProjects(() => fetchPage(undefined)).catch(
      thrown => thrown
    );

    expect(error).toBeInstanceOf(IncompleteProjectListError);
    expect(error).toMatchObject({ kind: 'no-next-page', rowsFetched: 2 });
  });

  it('fails at the page cap', async () => {
    // Each page has one project, and there is always a next page.
    let time = 1e9;
    const fetchPage = async (): Promise<ProjectsPage> => {
      time -= 1;
      return {
        projects: [project(`p${time}`, time)],
        pagination: { next: time },
      };
    };

    const error = await listAllProjects(fetchPage).catch(thrown => thrown);

    expect(error).toBeInstanceOf(IncompleteProjectListError);
    expect(error).toMatchObject({
      kind: 'page-cap',
      rowsFetched: PROJECTS_MAX_PAGES,
    });
  });

  it('throws the error of the first request as it is', async () => {
    const failure = new Error('first');

    await expect(
      listAllProjects(async () => {
        throw failure;
      })
    ).rejects.toBe(failure);
  });

  it('wraps the error of a later request with the number of projects read', async () => {
    const all = [5, 4, 3, 2, 1].map(time => project(`p${time}`, time));
    const { fetchPage } = api(all, 2);
    const failure = new Error('later');
    let requests = 0;

    const error = await listAllProjects(until => {
      if (++requests === 3) {
        throw failure;
      }
      return fetchPage(until);
    }).catch(thrown => thrown);

    expect(error).toBeInstanceOf(IncompleteProjectListError);
    expect(error).toMatchObject({ kind: 'request', rowsFetched: 3, failure });
  });
});
