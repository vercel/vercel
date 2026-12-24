import { afterEach, describe, it, expect, vi } from 'vitest';
import chalk from 'chalk';
import createLineIterator from 'line-async-iterator';
import projects from '../../../../src/commands/project';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import {
  defaultProject,
  useProject,
  useProjectList,
} from '../../../mocks/project';
import { client } from '../../../mocks/client';
import { listSubcommand } from '../../../../src/commands/project/command';
import { reportIncompleteList } from '../../../../src/commands/project/list-failure';
import { printError } from '../../../../src/util/error';
import {
  IncompleteProjectListError,
  PROJECTS_SEARCH_LIMIT,
} from '../../../../src/util/projects/list-all-projects';

import { parseSpacedTableRow } from '../../../helpers/parse-table';
import assert from 'node:assert';
import type { Project } from '@vercel-internals/types';

describe('list', () => {
  describe('invalid argument', () => {
    it('errors', async () => {
      useUser();
      client.setArgv('project', 'list', 'balderdash');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(2);
      await expect(client.stderr).toOutput('Invalid number of arguments');
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'project';
      const subcommand = 'list';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = projects(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('--update-required', () => {
    it('should track flag', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--update-required');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:list`,
          value: 'ls',
        },
        {
          key: `flag:update-required`,
          value: 'TRUE',
        },
      ]);
    });
  });

  describe('--next', () => {
    it('should track flag', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--next', '1', '--limit', '5');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:list`,
          value: 'ls',
        },
        {
          key: `option:next`,
          value: '[REDACTED]',
        },
        {
          key: `option:limit`,
          value: '[REDACTED]',
        },
      ]);
    });
  });

  describe('--filter', () => {
    it('should track flag', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--filter', 'my-app');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:list`,
          value: 'ls',
        },
        {
          key: `option:filter`,
          value: '[REDACTED]',
        },
      ]);
    });

    it('should pass filter to the API as the search query param', async () => {
      useUser();
      useTeams('team_dummy');

      let receivedSearch: string | undefined;
      client.scenario.get(`/v9/projects`, (req, res) => {
        receivedSearch = req.query.search as string | undefined;
        res.json({
          projects: [defaultProject],
          pagination: {},
        });
      });

      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--filter', 'my-app');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(0);
      expect(receivedSearch).toEqual('my-app');
    });
  });

  it('should not ask the API for the latest deployments', async () => {
    useUser();
    useTeams('team_dummy');

    let receivedQuery: Record<string, unknown> | undefined;
    client.scenario.get(`/v9/projects`, (req, res) => {
      receivedQuery = req.query;
      res.json({
        projects: [defaultProject],
        pagination: {},
      });
    });

    client.setArgv('project', 'ls');
    const exitCode = await projects(client);

    expect(exitCode).toEqual(0);
    expect(receivedQuery?.latestDeployments).toEqual('0');
    expect(receivedQuery?.limit).toEqual('20');
  });

  describe('--paused', () => {
    function pausedNames() {
      const result = JSON.parse(client.stdout.getFullOutput());
      return {
        names: result.projects.map((p: { name: string }) => p.name),
        pagination: result.pagination,
      };
    }

    it('should track flag', async () => {
      useUser();
      useTeams('team_dummy');
      useProjectList([]);

      client.setArgv('project', 'ls', '--paused');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:list', value: 'ls' },
        { key: 'flag:paused', value: 'TRUE' },
      ]);
    });

    it('lists only paused projects from every page', async () => {
      useUser();
      useTeams('team_dummy');
      const requests = useProjectList(
        Array.from({ length: 150 }, (_, i) => ({
          id: `prj_${i}`,
          name: `site-${i}`,
          updatedAt: 1000 - i,
          paused: i === 0 || i === 120 || i === 149,
        }))
      );

      client.setArgv('project', 'ls', '--paused', '--json');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(
        result.projects.map((p: { name: string; paused: boolean }) => [
          p.name,
          p.paused,
        ])
      ).toEqual([
        ['site-0', true],
        ['site-120', true],
        ['site-149', true],
      ]);
      expect(result.pagination).toEqual({ count: 3, next: null });
      expect(requests).toEqual([
        { limit: '100' },
        { limit: '100', until: '902' },
      ]);
    });

    it('stops at --limit and points --next at the last paused project', async () => {
      useUser();
      useTeams('team_dummy');
      useProjectList([
        { id: 'prj_a', name: 'site-a', paused: true, updatedAt: 300 },
        { id: 'prj_b', name: 'site-b', paused: true, updatedAt: 200 },
        { id: 'prj_c', name: 'site-c', paused: true, updatedAt: 100 },
      ]);

      client.setArgv('project', 'ls', '--paused', '--limit', '2', '--json');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(0);
      expect(pausedNames()).toEqual({
        names: ['site-a', 'site-b'],
        pagination: { count: 2, next: 200 },
      });
    });

    describe('projects updated at the same moment', () => {
      const tied = [
        { id: 'prj_a', name: 'site-a', paused: true, updatedAt: 300 },
        { id: 'prj_b', name: 'site-b', paused: true, updatedAt: 200 },
        { id: 'prj_c', name: 'site-c', paused: true, updatedAt: 200 },
      ];

      it('ends the page before them', async () => {
        useUser();
        useTeams('team_dummy');
        useProjectList(tied);

        client.setArgv('project', 'ls', '--paused', '--limit', '2', '--json');
        const exitCode = await projects(client);

        expect(exitCode).toEqual(0);
        expect(pausedNames()).toEqual({
          names: ['site-a'],
          pagination: { count: 1, next: 201 },
        });
      });

      it('lists all of them on the next page', async () => {
        useUser();
        useTeams('team_dummy');
        useProjectList(tied);

        client.setArgv(
          'project',
          'ls',
          '--paused',
          '--limit',
          '2',
          '--next',
          '201',
          '--json'
        );
        const exitCode = await projects(client);

        expect(exitCode).toEqual(0);
        expect(pausedNames()).toEqual({
          names: ['site-b', 'site-c'],
          pagination: { count: 2, next: null },
        });
      });

      it('runs past --limit when they fill the whole page', async () => {
        useUser();
        useTeams('team_dummy');
        useProjectList([
          { id: 'prj_a', name: 'site-a', paused: true, updatedAt: 200 },
          { id: 'prj_b', name: 'site-b', paused: true, updatedAt: 200 },
          { id: 'prj_c', name: 'site-c', paused: true, updatedAt: 200 },
          { id: 'prj_d', name: 'site-d', paused: true, updatedAt: 100 },
        ]);

        client.setArgv('project', 'ls', '--paused', '--limit', '2', '--json');
        const exitCode = await projects(client);

        expect(exitCode).toEqual(0);
        expect(pausedNames()).toEqual({
          names: ['site-a', 'site-b', 'site-c'],
          pagination: { count: 3, next: 200 },
        });
      });

      it('finds them across the API pages', async () => {
        useUser();
        useTeams('team_dummy');
        // The API's first page ends inside the pair updated at 500.
        useProjectList([
          ...Array.from({ length: 99 }, (_, i) => ({
            id: `prj_${i}`,
            name: `site-${i}`,
            updatedAt: 1000 - i,
          })),
          { id: 'prj_x', name: 'site-x', paused: true, updatedAt: 500 },
          { id: 'prj_y', name: 'site-y', paused: true, updatedAt: 500 },
        ]);

        client.setArgv('project', 'ls', '--paused', '--json');
        const exitCode = await projects(client);

        expect(exitCode).toEqual(0);
        expect(pausedNames()).toEqual({
          names: ['site-x', 'site-y'],
          pagination: { count: 2, next: null },
        });
      });
    });

    it('marks paused projects in the table', async () => {
      useUser();
      useTeams('team_dummy');
      useProjectList([{ id: 'prj_a', name: 'site-a', paused: true }]);

      client.setArgv('project', 'ls', '--paused');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(0);
      const lines = createLineIterator(client.stderr);
      await lines.next();
      const heading = await lines.next();
      expect(heading.value).toContain('that are paused');
      const [, rowLine] = client.stdout.getFullOutput().split('\n');
      const row = parseSpacedTableRow(rowLine);
      expect(row[0]).toEqual('site-a');
      expect(row[row.length - 1]).toEqual('Paused');
    });

    it('says when no projects are paused', async () => {
      useUser();
      useTeams('team_dummy');
      useProjectList([{ id: 'prj_a', name: 'site-a', paused: false }]);

      client.setArgv('project', 'ls', '--paused');
      const exitCode = await projects(client);

      expect(exitCode).toEqual(0);
      await expect(client.stderr).toOutput('No projects found under');
    });
  });

  describe('--json', () => {
    it('should track flag', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--json');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: `subcommand:list`,
          value: 'ls',
        },
        {
          key: `flag:json`,
          value: 'TRUE',
        },
      ]);
    });

    it('should output projects in JSON format', async () => {
      const user = useUser();
      useTeams('team_dummy');
      const project = useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--json');
      await projects(client);

      const output = client.stdout.getFullOutput();

      const parsedOutput = JSON.parse(output);
      expect(parsedOutput).toMatchObject({
        projects: expect.arrayContaining([
          expect.objectContaining({
            name: project.project.name,
            id: project.project.id,
            latestProductionUrl: expect.any(String),
            updatedAt: expect.any(Number),
            nodeVersion: null,
            deprecated: false,
            paused: false,
          }),
        ]),
        pagination: expect.any(Object),
        contextName: user.username,
        elapsed: expect.any(String),
      });
    });
  });

  describe('--format', () => {
    it('should track telemetry for --format json', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--format', 'json');
      await projects(client);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'subcommand:list',
          value: 'ls',
        },
        {
          key: 'option:format',
          value: 'json',
        },
      ]);
    });

    it('outputs projects as valid JSON that can be piped to jq', async () => {
      useUser();
      useTeams('team_dummy');
      useProject({
        ...defaultProject,
      });

      client.setArgv('project', 'ls', '--format', 'json');
      const exitCode = await projects(client);
      expect(exitCode).toEqual(0);

      const output = client.stdout.getFullOutput();
      // Should be valid JSON - this will throw if not parseable
      const jsonOutput = JSON.parse(output);

      expect(jsonOutput).toHaveProperty('projects');
      expect(jsonOutput).toHaveProperty('pagination');
      expect(Array.isArray(jsonOutput.projects)).toBe(true);
    });
  });

  it('should list projects', async () => {
    const user = useUser();
    useTeams('team_dummy');
    const project = useProject({
      ...defaultProject,
    });

    client.setArgv('project', 'ls');
    await projects(client);

    const lines = createLineIterator(client.stderr);

    let line = await lines.next();
    expect(line.value).toEqual(`Fetching projects in ${user.username}`);

    line = await lines.next();
    expect(line.value).toContain(user.username);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    const [headerLine, dataLine] = client.stdout.getFullOutput().split('\n');
    const header = parseSpacedTableRow(headerLine);
    expect(header).toEqual([
      'Project Name',
      'Latest Production URL',
      'Updated',
      'Node Version',
      'Status',
    ]);

    const data = parseSpacedTableRow(dataLine);
    data.pop();
    expect(data).toEqual([project.project.name, 'https://foobar.com']);
  });

  it('should list projects when there is no production deployment', async () => {
    const user = useUser();
    useTeams('team_dummy');
    assert(defaultProject.targets?.production);
    const project = useProject({
      ...defaultProject,
      targets: {
        production: {
          ...defaultProject.targets.production,
          alias: [],
        },
      },
    });

    client.setArgv('project', 'ls');
    await projects(client);

    const lines = createLineIterator(client.stderr);

    let line = await lines.next();
    expect(line.value).toEqual(`Fetching projects in ${user.username}`);

    line = await lines.next();
    expect(line.value).toContain(user.username);

    // empty line
    line = await lines.next();
    expect(line.value).toEqual('');

    const [headerLine, dataLine] = client.stdout.getFullOutput().split('\n');
    const header = parseSpacedTableRow(headerLine);
    expect(header).toEqual([
      'Project Name',
      'Latest Production URL',
      'Updated',
      'Node Version',
      'Status',
    ]);

    const data = parseSpacedTableRow(dataLine);
    data.pop();
    expect(data).toEqual([project.project.name, '--']);
  });

  describe('output streams', () => {
    const NEXT = 1584722256000;

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    /** Answers the projects request with one page. */
    function usePage(
      projectList: Array<Partial<Project>>,
      next: number | null = null
    ) {
      client.scenario.get('/v9/projects', (_req, res) => {
        res.json({
          projects: projectList.map(project => ({
            ...defaultProject,
            ...project,
          })),
          pagination: { count: projectList.length, next, prev: null },
        });
      });
    }

    /**
     * Records each write to stdout and stderr in the order it happens: what a
     * terminal that shows both streams prints.
     */
    function recordTerminal() {
      const writes: string[] = [];
      for (const stream of [client.stdout, client.stderr]) {
        const write = stream.write.bind(stream);
        vi.spyOn(stream, 'write').mockImplementation(((
          chunk: unknown,
          ...rest: unknown[]
        ) => {
          writes.push(String(chunk));
          return (write as (...args: unknown[]) => boolean)(chunk, ...rest);
        }) as typeof stream.write);
      }
      return () => writes.join('').replace(/\[\d+m?s\]/, '[TIME]');
    }

    const twoProjects = [
      { id: 'prj_a', name: 'site-a', nodeVersion: '24.x' },
      { id: 'prj_b', name: 'site-b', paused: true },
    ] as Array<Partial<Project>>;

    it('keeps the --paused heading, warning, and resume hint on stderr', async () => {
      useUser();
      useTeams('team_dummy');
      // More than one API page of projects updated at the same moment: the
      // list is incomplete, which adds a warning.
      useProjectList(
        Array.from({ length: 101 }, (_, i) => ({
          id: `prj_${i}`,
          name: `site-${i}`,
          paused: true,
          updatedAt: 200,
        }))
      );

      client.setArgv('project', 'ls', '--paused');
      expect(await projects(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      const stderr = client.stderr.getFullOutput();
      const lines = stdout.split('\n');
      expect(lines.pop()).toBe('');
      expect(lines).toHaveLength(101);
      expect(parseSpacedTableRow(lines[1])).toEqual(
        expect.arrayContaining(['site-0', 'Paused'])
      );
      for (const text of [
        'that are paused',
        'Some paused projects may be missing.',
        'Resume them all',
      ]) {
        expect(stderr).toContain(text);
        expect(stdout).not.toContain(text);
      }
      expect(stderr).not.toContain('site-0');
    });

    // This test also passes when the table is on stderr: a terminal that
    // shows both streams prints the same lines as before the table moved.
    it('prints the same lines in the same order on a terminal', async () => {
      const user = useUser();
      useTeams('team_dummy');
      usePage([{ id: 'prj_a', name: 'site-a' }], NEXT);
      const terminal = recordTerminal();

      client.setArgv('project', 'ls');
      expect(await projects(client)).toBe(0);

      expect(terminal()).toMatch(
        new RegExp(
          [
            `^Fetching projects in ${user.username}`,
            `> Projects found under ${user.username} \\x08 \\[TIME\\]`,
            '',
            '  Project Name +Latest Production URL +Updated +Node Version +Status *',
            '  site-a +https://foobar\\.com +\\d+[a-z]+ *',
            '',
            '  Next page:',
            `    vercel project ls --next=${NEXT}`,
            '',
            '  All pages:',
            '    vercel project ls --all',
            '$',
          ].join('\n')
        )
      );
    });

    it('writes nothing to stdout on a terminal when there are no projects', async () => {
      const user = useUser();
      useTeams('team_dummy');
      usePage([]);

      client.setArgv('project', 'ls');
      expect(await projects(client)).toBe(0);

      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        `No projects found under ${user.username}`
      );
    });

    describe('when stdout is not a terminal', () => {
      const HEADER =
        'Project Name\tLatest Production URL\tUpdated\tNode Version\tStatus\n';
      const ROWS =
        'site-a\thttps://foobar.com\t2026-11-08T17:46:00.000Z\t24.x\t-\n' +
        'site-b\t-\t2026-11-07T09:30:15.250Z\t-\tPaused\n';
      assert(defaultProject.targets?.production);
      const datedProjects = [
        {
          id: 'prj_a',
          name: 'site-a',
          nodeVersion: '24.x',
          updatedAt: Date.UTC(2026, 10, 8, 17, 46),
        },
        {
          id: 'prj_b',
          name: 'site-b',
          paused: true,
          updatedAt: Date.UTC(2026, 10, 7, 9, 30, 15, 250),
          targets: {
            production: { ...defaultProject.targets.production, alias: [] },
          },
        },
      ] as Array<Partial<Project>>;

      it('writes tab-separated rows with a header and ISO times', async () => {
        const user = useUser();
        useTeams('team_dummy');
        usePage(datedProjects, NEXT);
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        expect(await projects(client)).toBe(0);

        // No gutter, padding, or blank lines: every line is one record.
        expect(client.stdout.getFullOutput()).toBe(HEADER + ROWS);
        // stderr has no table, and one blank line where the table was.
        expect(
          client.stderr.getFullOutput().replace(/\[\d+m?s\]/, '[TIME]')
        ).toBe(
          `Fetching projects in ${user.username}\n` +
            `> Projects found under ${user.username} \b [TIME]\n` +
            '\n' +
            `  Next page:\n    vercel project ls --next=${NEXT}\n` +
            '\n' +
            '  All pages:\n    vercel project ls --all\n'
        );
      });

      it('writes - for each cell with no value', async () => {
        assert(defaultProject.targets?.production);
        const bare = [
          {
            id: 'prj_a',
            name: 'site-a',
            updatedAt: Date.UTC(2026, 10, 8, 17, 46),
            targets: {
              production: { ...defaultProject.targets.production, alias: [] },
            },
          },
        ] as Array<Partial<Project>>;
        useUser();
        useTeams('team_dummy');
        usePage(bare);
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        expect(await projects(client)).toBe(0);

        const stdout = client.stdout.getFullOutput();
        expect(stdout).toBe(
          `${HEADER}site-a\t-\t2026-11-08T17:46:00.000Z\t-\t-\n`
        );
        const row = stdout.split('\n')[1];
        const cells = row.split('\t');
        expect(cells).toHaveLength(5);
        expect(cells.every(cell => cell !== '')).toBe(true);
        // `IFS=$'\t' read` takes a run of tabs as one separator, so an empty
        // cell would move the cells after it one column to the left.
        expect(row.split(/\t+/).filter(Boolean)).toHaveLength(5);

        // --json keeps its own values for the same project.
        client.reset();
        useUser();
        useTeams('team_dummy');
        usePage(bare);
        client.stdout.isTTY = false;
        client.setArgv('project', 'ls', '--json');
        expect(await projects(client)).toBe(0);
        expect(JSON.parse(client.stdout.getFullOutput()).projects).toEqual([
          expect.objectContaining({
            name: 'site-a',
            latestProductionUrl: '--',
            nodeVersion: null,
            paused: false,
          }),
        ]);
      });

      it('writes only the header row when there are no projects', async () => {
        const user = useUser();
        useTeams('team_dummy');
        usePage([]);
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        expect(await projects(client)).toBe(0);

        expect(client.stdout.getFullOutput()).toBe(HEADER);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(`No projects found under ${user.username}`);
        expect(stderr).not.toContain('Project Name');
      });

      it('has no styling, even when color is on', async () => {
        const level = chalk.level;
        try {
          useUser();
          useTeams('team_dummy');
          usePage(datedProjects);
          client.setArgv('project', 'ls');
          // `setArgv` turns color off, so turn it on after.
          chalk.level = 1;
          expect(await projects(client)).toBe(0);
          // The terminal table is styled, so this run would show a leak.
          expect(client.stdout.getFullOutput()).toContain('\u001b[');

          client.reset();
          useUser();
          useTeams('team_dummy');
          usePage(datedProjects);
          client.stdout.isTTY = false;
          client.setArgv('project', 'ls');
          chalk.level = 1;
          expect(await projects(client)).toBe(0);
          expect(client.stdout.getFullOutput()).toBe(HEADER + ROWS);
        } finally {
          chalk.level = level;
        }
      });

      it('keeps one record on each line and five cells in each record', async () => {
        useUser();
        useTeams('team_dummy');
        usePage([
          {
            id: 'prj_a',
            name: 'site\t-a\nsite-x',
            nodeVersion: '\u001b[31m24.x\u001b[0m',
            updatedAt: Date.UTC(2026, 10, 8, 17, 46),
          },
        ]);
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        expect(await projects(client)).toBe(0);

        // The tab and the newline in the name show as `\t` and `\n`.
        expect(client.stdout.getFullOutput()).toBe(
          `${HEADER}site\\t-a\\nsite-x\thttps://foobar.com\t2026-11-08T17:46:00.000Z\t24.x\t-\n`
        );
      });

      it('writes nothing to stdout when the request fails', async () => {
        useUser();
        useTeams('team_dummy');
        client.scenario.get('/v9/projects', (_req, res) => {
          res.status(403).json({
            error: { code: 'forbidden', message: 'Not authorized' },
          });
        });
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        // The entry point prints this error and exits with code 1.
        await expect(projects(client)).rejects.toMatchObject({ status: 403 });

        // No header row: an empty stdout does not look like an empty list.
        expect(client.stdout.getFullOutput()).toBe('');
      });
    });

    it('keeps escape sequences in a project name off a terminal', async () => {
      useUser();
      useTeams('team_dummy');
      usePage([
        {
          id: 'prj_a',
          name: 'site\u001b[2J-a\nsite-x',
          nodeVersion: '\u001b]0;title\u000724.x',
        },
      ]);

      client.setArgv('project', 'ls');
      expect(await projects(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      // No control character other than the newline that ends each line.
      expect(stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
      const lines = stdout.split('\n');
      expect(lines.pop()).toBe('');
      expect(lines).toHaveLength(2);
      expect(parseSpacedTableRow(lines[1])).toEqual(
        expect.arrayContaining([
          'site-a\\nsite-x',
          'https://foobar.com',
          '24.x',
        ])
      );
    });

    // The format follows stdout only. The other parts of the mode do not
    // change which stream gets the table.
    it.each([
      ['a terminal', () => {}, 'aligned'],
      [
        'stdin piped',
        () => {
          client.stdin.isTTY = false;
        },
        'aligned',
      ],
      [
        '--non-interactive on a terminal',
        () => {
          client.nonInteractive = true;
        },
        'aligned',
      ],
      [
        'CI on a terminal',
        () => {
          vi.stubEnv('CI', '1');
        },
        'aligned',
      ],
      [
        'stdout redirected',
        () => {
          client.stdout.isTTY = false;
        },
        'tabs',
      ],
      [
        'stdout and stderr redirected',
        () => {
          client.stdout.isTTY = false;
          client.stderr.isTTY = false;
        },
        'tabs',
      ],
      [
        'a detected agent',
        () => {
          client.isAgent = true;
          client.nonInteractive = true;
          client.stdin.isTTY = false;
          client.stdout.isTTY = false;
          client.stderr.isTTY = false;
        },
        'tabs',
      ],
    ] as const)('with %s, stdout has the table and stderr has the rest', async (_mode, setMode, format) => {
      const user = useUser();
      useTeams('team_dummy');
      usePage(twoProjects, NEXT);
      setMode();

      client.setArgv('project', 'ls');
      expect(await projects(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      const lines = stdout.split('\n');
      expect(lines.pop()).toBe('');
      expect(
        lines.map(line =>
          format === 'tabs' ? line.split('\t') : parseSpacedTableRow(line)
        )
      ).toEqual([
        [
          'Project Name',
          'Latest Production URL',
          'Updated',
          'Node Version',
          'Status',
        ],
        expect.arrayContaining(['site-a', 'https://foobar.com', '24.x']),
        expect.arrayContaining(['site-b', 'https://foobar.com', 'Paused']),
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain(`Projects found under ${user.username}`);
      expect(stderr).toContain(`vercel project ls --next=${NEXT}`);
      expect(stderr).toContain('  All pages:\n    vercel project ls --all\n');
      expect(stdout).not.toContain('All pages');
      expect(stderr).not.toContain('Project Name');
      expect(stderr).not.toContain('site-a');
    });

    it.each([
      ['a terminal', true],
      ['a redirected stdout', false],
    ])('writes only the JSON document to stdout with --json on %s', async (_mode, tty) => {
      useUser();
      useTeams('team_dummy');
      usePage(twoProjects, NEXT);
      client.stdout.isTTY = tty;

      client.setArgv('project', 'ls', '--json');
      expect(await projects(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      const { elapsed: _elapsed, ...document } = JSON.parse(stdout);
      expect(document).toEqual({
        projects: [
          {
            name: 'site-a',
            id: 'prj_a',
            latestProductionUrl: 'https://foobar.com',
            updatedAt: defaultProject.updatedAt,
            nodeVersion: '24.x',
            deprecated: false,
            paused: false,
          },
          {
            name: 'site-b',
            id: 'prj_b',
            latestProductionUrl: 'https://foobar.com',
            updatedAt: defaultProject.updatedAt,
            nodeVersion: null,
            deprecated: false,
            paused: true,
          },
        ],
        pagination: { count: 2, next: NEXT, prev: null },
        contextName: expect.any(String),
      });
      expect(stdout).not.toContain('Project Name');
      expect(client.stderr.getFullOutput()).not.toContain('Project Name');
    });

    it('writes nothing to stdout for a usage error', async () => {
      useUser();
      useTeams('team_dummy');
      usePage(twoProjects);

      client.setArgv('project', 'ls', '--next', 'oops');
      expect(await projects(client)).toBe(2);

      expect(client.stdout.getFullOutput()).toBe('');
    });
  });
  describe('--all', () => {
    const HEADER =
      'Project Name\tLatest Production URL\tUpdated\tNode Version\tStatus\n';
    const FORBIDDEN = {
      status: 403,
      json: { error: { code: 'forbidden', message: 'Not authorized' } },
    };

    afterEach(() => {
      vi.restoreAllMocks();
    });

    /** `count` projects. `site-0` has the newest update. */
    function numbered(
      count: number,
      extra: (i: number) => Partial<Project> = () => ({})
    ): Array<Partial<Project>> {
      return Array.from({ length: count }, (_, i) => ({
        id: `prj_${i}`,
        name: `site-${i}`,
        updatedAt: 1000 - i,
        ...extra(i),
      }));
    }

    function siteNames(count: number) {
      return Array.from({ length: count }, (_, i) => `site-${i}`);
    }

    /** The project names in the tab-separated table on stdout. */
    function tableNames() {
      const lines = client.stdout.getFullOutput().split('\n');
      expect(lines.pop()).toBe('');
      expect(`${lines.shift()}\n`).toBe(HEADER);
      return lines.map(line => line.split('\t')[0]);
    }

    function jsonResult() {
      return JSON.parse(client.stdout.getFullOutput());
    }

    function jsonNames() {
      return jsonResult().projects.map(
        (p: { name: string }) => p.name
      ) as string[];
    }

    /** The JSON error document: the last line of stderr. */
    function errorDocument() {
      const lines = client.stderr.getFullOutput().trim().split('\n');
      return JSON.parse(lines[lines.length - 1]);
    }

    /**
     * Serves `GET /v9/projects` the way the API pages it, like
     * `useProjectList`. It also applies `search` (to the name, at most 300
     * projects) and `deprecated` (Node.js 18.x), so a test sees a filter that
     * the API did not get. `answer` runs before each response: it can change
     * `all`, or return another response for that request.
     */
    function useApi(
      list: Array<Partial<Project>>,
      answer?: (
        request: number,
        all: Project[]
      ) => { status?: number; json?: unknown; text?: string } | undefined
    ) {
      const all = list.map(
        project => ({ ...defaultProject, ...project }) as Project
      );
      const requests: Array<Record<string, unknown>> = [];
      client.scenario.get('/v9/projects', (req, res) => {
        requests.push(req.query);
        const other = answer?.(requests.length, all);
        if (other) {
          res.status(other.status ?? 200);
          if (other.text === undefined) {
            res.json(other.json);
          } else {
            res.type('text/html').send(other.text);
          }
          return;
        }
        const { search, deprecated } = req.query;
        const limit = Number(req.query.limit ?? 20);
        const until = req.query.until ? Number(req.query.until) : Infinity;
        // A search returns at most 300 projects, before any other filter.
        const found = search
          ? all
              .filter(project => project.name.includes(String(search)))
              .slice(0, 300)
          : all;
        const page = found
          .filter(
            project =>
              project.updatedAt < until &&
              (deprecated !== 'true' || project.nodeVersion === '18.x')
          )
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, limit);
        res.json({
          projects: page,
          pagination: {
            count: page.length,
            next:
              page.length === limit ? page[page.length - 1].updatedAt : null,
            prev: null,
          },
        });
      });
      return requests;
    }

    /** Answers each request after the first one with `response`. */
    function laterPages(response: {
      status?: number;
      json?: unknown;
      text?: string;
    }) {
      return (request: number) => (request > 1 ? response : undefined);
    }

    it('prints every project once, in order, when stdout is not a terminal', async () => {
      const user = useUser();
      useTeams('team_dummy');
      const requests = useApi(numbered(250));
      client.stdout.isTTY = false;

      client.setArgv('project', 'ls', '--all');
      expect(await projects(client)).toBe(0);

      expect(tableNames()).toEqual(siteNames(250));
      // Each later page starts at the last update time of the page before.
      // The last request reads the newest page again.
      expect(requests).toEqual([
        { limit: '100', latestDeployments: '0' },
        { limit: '100', latestDeployments: '0', until: '902' },
        { limit: '100', latestDeployments: '0', until: '803' },
        { limit: '100', latestDeployments: '0' },
      ]);
      expect(
        client.stderr.getFullOutput().replace(/\[\d+m?s\]/, '[TIME]')
      ).toBe(
        `Fetching projects in ${user.username}\n` +
          `> Projects found under ${user.username} \b [TIME]\n` +
          '\n'
      );
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:list', value: 'ls' },
        { key: 'flag:all', value: 'TRUE' },
      ]);
    });

    it.each([
      ['--all'],
      ['-a'],
    ])('returns every project in one JSON document with %s', async flag => {
      useUser();
      useTeams('team_dummy');
      const requests = useApi(numbered(250));

      client.setArgv('project', 'ls', flag, '--json');
      expect(await projects(client)).toBe(0);

      const result = jsonResult();
      // The same fields as a list of one page.
      expect(Object.keys(result)).toEqual([
        'projects',
        'pagination',
        'contextName',
        'elapsed',
      ]);
      expect(jsonNames()).toEqual(siteNames(250));
      expect(result.pagination).toEqual({ count: 250, next: null, prev: null });
      expect(requests.map(request => request.until)).toEqual([
        undefined,
        '902',
        '803',
        undefined,
      ]);
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Next page');
      expect(stderr).not.toContain('All pages');
    });

    it('has the pagination fields of a list of one page', async () => {
      useUser();
      useTeams('team_dummy');
      useApi(numbered(30));
      client.setArgv('project', 'ls', '--json');
      expect(await projects(client)).toBe(0);
      const onePage = jsonResult().pagination;

      client.reset();
      useUser();
      useTeams('team_dummy');
      useApi(numbered(30));
      client.setArgv('project', 'ls', '--all', '--json');
      expect(await projects(client)).toBe(0);
      const allPages = jsonResult().pagination;

      expect(onePage).toEqual({ count: 20, next: 981, prev: null });
      expect(Object.keys(allPages)).toEqual(Object.keys(onePage));
      expect(allPages).toEqual({ count: 30, next: null, prev: null });
    });

    it('prints the aligned table and no hint on a terminal', async () => {
      useUser();
      useTeams('team_dummy');
      useApi(numbered(150));

      client.setArgv('project', 'ls', '--all');
      expect(await projects(client)).toBe(0);

      const lines = client.stdout.getFullOutput().split('\n');
      expect(lines.pop()).toBe('');
      expect(parseSpacedTableRow(lines[0])[0]).toBe('Project Name');
      expect(lines.slice(1).map(line => parseSpacedTableRow(line)[0])).toEqual(
        siteNames(150)
      );
      const stderr = client.stderr.getFullOutput();
      expect(stderr).not.toContain('Next page');
      expect(stderr).not.toContain('All pages');
    });

    it('makes one request when the projects fit on one page', async () => {
      useUser();
      useTeams('team_dummy');
      const requests = useApi(numbered(3));
      client.stdout.isTTY = false;

      client.setArgv('project', 'ls', '--all');
      expect(await projects(client)).toBe(0);

      expect(tableNames()).toEqual(siteNames(3));
      expect(requests).toEqual([{ limit: '100', latestDeployments: '0' }]);
    });

    it('writes only the header row when there are no projects', async () => {
      const user = useUser();
      useTeams('team_dummy');
      useApi([]);
      client.stdout.isTTY = false;

      client.setArgv('project', 'ls', '--all');
      expect(await projects(client)).toBe(0);

      expect(client.stdout.getFullOutput()).toBe(HEADER);
      expect(client.stderr.getFullOutput()).toContain(
        `No projects found under ${user.username}`
      );
    });

    it('keeps the projects that share an update time across a page boundary', async () => {
      useUser();
      useTeams('team_dummy');
      // The first page of the API ends inside the three projects updated at
      // 500. The cursor of the API starts the next page after all of them.
      const requests = useApi([
        ...numbered(98),
        { id: 'prj_x', name: 'site-x', updatedAt: 500 },
        { id: 'prj_y', name: 'site-y', updatedAt: 500 },
        { id: 'prj_z', name: 'site-z', updatedAt: 500 },
        { id: 'prj_old', name: 'site-old', updatedAt: 400 },
      ]);

      client.setArgv('project', 'ls', '--all', '--json');
      expect(await projects(client)).toBe(0);

      expect(jsonNames()).toEqual([
        ...siteNames(98),
        'site-x',
        'site-y',
        'site-z',
        'site-old',
      ]);
      expect(requests.map(request => request.until)).toEqual([
        undefined,
        '501',
        undefined,
      ]);
    });

    it('reads search pages that are not in update order', async () => {
      useUser();
      useTeams('team_dummy');
      // With `search`, the API sorts each page by relevance. Its `next` is
      // the update time of the last project, not of the oldest project.
      const all = numbered(250).map(project => ({
        ...defaultProject,
        ...project,
      }));
      const untils: unknown[] = [];
      client.scenario.get('/v9/projects', (req, res) => {
        untils.push(req.query.until);
        const until = req.query.until ? Number(req.query.until) : Infinity;
        const page = all
          .filter(project => project.updatedAt! < until)
          .slice(0, 100)
          .reverse();
        res.json({
          projects: page,
          pagination: {
            count: page.length,
            next: page.length === 100 ? page[99].updatedAt : null,
            prev: null,
          },
        });
      });

      client.setArgv('project', 'ls', '--all', '--query', 'site', '--json');
      expect(await projects(client)).toBe(0);

      const names = jsonNames();
      expect(names).toHaveLength(250);
      expect([...names].sort()).toEqual(siteNames(250).sort());
      expect(untils).toEqual([undefined, '902', '803', undefined]);
    });

    it('returns a project that changes after the first request', async () => {
      useUser();
      useTeams('team_dummy');
      // An update moves `site-200` to the start of the list, before the
      // command reads the page that had it.
      const requests = useApi(numbered(250), (request, all) => {
        if (request === 2) {
          all[200].updatedAt = 5000;
        }
        return undefined;
      });

      client.setArgv('project', 'ls', '--all', '--json');
      expect(await projects(client)).toBe(0);

      const names = jsonNames();
      expect(names).toHaveLength(250);
      expect(new Set(names).size).toBe(250);
      // It has the newest update, so it is the first row.
      expect(names[0]).toBe('site-200');
      expect(jsonResult().pagination).toEqual({
        count: 250,
        next: null,
        prev: null,
      });
      expect(requests.map(request => request.until)).toEqual([
        undefined,
        '902',
        '803',
        undefined,
      ]);
    });

    it('sends --query with each page, and returns only the matches', async () => {
      useUser();
      useTeams('team_dummy');
      const requests = useApi(numbered(250));
      // `site-1`, `site-10` to `site-19`, and `site-100` to `site-199`.
      const matches = siteNames(250).filter(name => name.includes('site-1'));
      expect(matches).toHaveLength(111);

      client.setArgv('project', 'ls', '--all', '--query', 'site-1', '--json');
      expect(await projects(client)).toBe(0);

      expect(jsonNames()).toEqual(matches);
      expect(jsonResult()).not.toHaveProperty('warnings');
      expect(requests).toEqual([
        { limit: '100', latestDeployments: '0', search: 'site-1' },
        {
          limit: '100',
          latestDeployments: '0',
          search: 'site-1',
          until: '813',
        },
        { limit: '100', latestDeployments: '0', search: 'site-1' },
      ]);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:list', value: 'ls' },
        { key: 'flag:all', value: 'TRUE' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'option:query', value: '[REDACTED]' },
      ]);
    });

    it('sends --update-required with each page, and returns only those projects', async () => {
      useUser();
      useTeams('team_dummy');
      // The API returns a project for `deprecated` only when it has Node.js 18.
      const requests = useApi(
        numbered(250, i => ({ nodeVersion: i % 2 === 0 ? '18.x' : '24.x' }))
      );
      const old = siteNames(250).filter((_, i) => i % 2 === 0);

      client.setArgv('project', 'ls', '--all', '--update-required', '--json');
      expect(await projects(client)).toBe(0);

      const result = jsonResult();
      expect(jsonNames()).toEqual(old);
      expect(
        result.projects.map((p: { nodeVersion: string }) => p.nodeVersion)
      ).toEqual(old.map(() => '18.x'));
      expect(result.pagination).toEqual({ count: 125, next: null, prev: null });
      expect(requests).toEqual([
        { limit: '100', latestDeployments: '0', deprecated: 'true' },
        {
          limit: '100',
          latestDeployments: '0',
          deprecated: 'true',
          until: '803',
        },
        { limit: '100', latestDeployments: '0', deprecated: 'true' },
      ]);
    });

    it('gives the search limit of the API in the help of --query', () => {
      const query = listSubcommand.options.find(
        option => option.name === 'query'
      );
      expect(query?.description).toContain(
        `returns at most ${PROJECTS_SEARCH_LIMIT} projects`
      );
    });

    describe('with --query and the most projects a search returns', () => {
      const WARNING =
        'Some projects may be missing. A search returns at most 300 projects. Use a narrower --query.';
      // 350 projects match. The search of the API stops at 300 of them.
      const capped = () => numbered(350, i => ({ paused: i % 10 === 0 }));

      it('warns on stderr that projects may be missing', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(capped());
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--query', 'site');
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toHaveLength(300);
        expect(client.stderr.getFullOutput()).toContain(`! ${WARNING}\n`);
        expect(client.stdout.getFullOutput()).not.toContain('may be missing');
      });

      it('puts the warning in the JSON warnings list', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(capped());

        client.setArgv('project', 'ls', '--all', '--query', 'site', '--json');
        expect(await projects(client)).toBe(0);

        const result = jsonResult();
        expect(result.projects).toHaveLength(300);
        expect(result.warnings).toEqual([
          { reason: 'incomplete_results', message: WARNING },
        ]);
        expect(client.stderr.getFullOutput()).not.toContain('may be missing');
      });

      it('warns with --paused too, for the projects that the search returned', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(capped());
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--paused', '--query', 'site');
        expect(await projects(client)).toBe(0);

        // 30 of the 300 projects that the search returned are paused.
        expect(tableNames()).toHaveLength(30);
        expect(client.stderr.getFullOutput()).toContain(`! ${WARNING}\n`);

        client.reset();
        useUser();
        useTeams('team_dummy');
        useApi(capped());
        client.setArgv(
          'project',
          'ls',
          '--all',
          '--paused',
          '--query',
          'site',
          '--json'
        );
        expect(await projects(client)).toBe(0);

        const result = jsonResult();
        expect(result.projects).toHaveLength(30);
        expect(result.pagination).toEqual({
          count: 30,
          next: null,
          prev: null,
        });
        expect(result.warnings).toEqual([
          { reason: 'incomplete_results', message: WARNING },
        ]);
      });

      it.each([
        ['fewer matches', numbered(299), ['--all', '--query', 'site']],
        ['no --query', capped(), ['--all']],
        ['no --all', capped(), ['--query', 'site', '--limit', '100']],
      ])('does not warn with %s', async (_case, list, args) => {
        useUser();
        useTeams('team_dummy');
        useApi(list);

        client.setArgv('project', 'ls', ...args, '--json');
        expect(await projects(client)).toBe(0);

        expect(jsonResult()).not.toHaveProperty('warnings');
      });
    });

    describe('with --paused', () => {
      // 50 of the 250 projects are paused: more than the default page of 20.
      const fifty = () =>
        numbered(250, i => ({ paused: i % 5 === 0 })) as Array<
          Partial<Project>
        >;
      const pausedNames = Array.from({ length: 50 }, (_, i) => `site-${i * 5}`);

      it('returns every paused project', async () => {
        useUser();
        useTeams('team_dummy');
        const requests = useApi(fifty());

        client.setArgv('project', 'ls', '--all', '--paused', '--json');
        expect(await projects(client)).toBe(0);

        expect(jsonNames()).toEqual(pausedNames);
        expect(jsonResult().pagination).toEqual({
          count: 50,
          next: null,
          prev: null,
        });
        // The requests of `--all`: the API can't filter by `paused`.
        expect(requests).toEqual([
          { limit: '100', latestDeployments: '0' },
          { limit: '100', latestDeployments: '0', until: '902' },
          { limit: '100', latestDeployments: '0', until: '803' },
          { limit: '100', latestDeployments: '0' },
        ]);
      });

      it('lists a paused project that changes between two pages', async () => {
        useUser();
        useTeams('team_dummy');
        // An update moves the paused `site-200` to the start of the list,
        // before the command reads the page that had it.
        useApi(fifty(), (request, all) => {
          if (request === 2) {
            all[200].updatedAt = 5000;
          }
          return undefined;
        });

        client.setArgv('project', 'ls', '--all', '--paused', '--json');
        expect(await projects(client)).toBe(0);

        const names = jsonNames();
        expect(names).toHaveLength(50);
        expect(names[0]).toBe('site-200');
        expect([...names].sort()).toEqual([...pausedNames].sort());
      });

      it('fails for more than one page of projects with one update time, as --all does', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(150, () => ({ updatedAt: 200, paused: true })));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--paused');
        expect(await projects(client)).toBe(1);

        // No part of the list, and no warning in place of the failure.
        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          ' Failed to list every paused project. The list stopped after 100 projects.\n' +
            "  More projects than one page (100) have the same update time. The Vercel API can't list all of them.\n" +
            '  The command printed no projects.\n' +
            '\n' +
            '  List fewer projects with a search:\n' +
            '    vercel project ls --all --paused --query <TEXT>\n'
        );
        expect(stderr).not.toContain('may be missing');
      });

      it('prints every paused project and no page hint', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(fifty());
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--paused');
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toEqual(pausedNames);
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain('that are paused');
        expect(stderr).not.toContain('Next page');
        expect(stderr).not.toContain('All pages');
      });

      it('stops at the default page without --all, and points to --all', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(fifty());
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--paused');
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toEqual(pausedNames.slice(0, 20));
        expect(client.stderr.getFullOutput()).toContain(
          '  Next page:\n    vercel project ls --paused --next=905\n' +
            '\n' +
            '  All pages:\n    vercel project ls --paused --all\n'
        );
      });

      it('reports a later page that fails, and prints no projects', async () => {
        useUser();
        useTeams('team_dummy');
        const requests = useApi(fifty(), laterPages(FORBIDDEN));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--paused');
        expect(await projects(client)).toBe(1);

        expect(requests).toHaveLength(2);
        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        // The count is of the projects that the command read.
        expect(stderr).toContain(
          ' Failed to list every paused project. The list stopped after 100 projects.\n' +
            '  The Vercel API returned HTTP status 403.\n' +
            '  The command printed no projects.\n' +
            '\n' +
            '  Run the command again:\n' +
            '    vercel project ls --all --paused\n'
        );
        expect(stderr).not.toContain('Not authorized');
      });

      it('writes the JSON error document for a later page that fails', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(fifty(), laterPages(FORBIDDEN));

        client.setArgv('project', 'ls', '--all', '--paused', '--json');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        expect(errorDocument()).toMatchObject({
          status: 'error',
          reason: 'api_error',
          message:
            'Failed to list every paused project. The list stopped after 100 projects.',
          next: [
            {
              command: 'vercel project ls --all --paused --json',
              argv: ['vercel', 'project', 'ls', '--all', '--paused', '--json'],
              when: 'Run the command again',
            },
          ],
          data: {
            rowsFetched: 100,
            pagination: { next: null },
            httpStatus: 403,
          },
        });
      });

      it('gives one plain sentence for a later response with no projects field', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(fifty(), laterPages({ json: {} }));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--paused');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          ' Failed to list every paused project. The list stopped after 100 projects.\n' +
            '  A request for more projects failed.\n' +
            '  The command printed no projects.\n'
        );
        expect(stderr).not.toMatch(/TypeError|undefined|iterable|response has/);
      });

      it('throws the error of a later page without --all, as before', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(fifty(), laterPages(FORBIDDEN));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--paused');
        // The entry point prints this error and exits with code 1.
        await expect(projects(client)).rejects.toMatchObject({ status: 403 });

        expect(client.stdout.getFullOutput()).toBe('');
      });
    });

    describe('with --next or --limit', () => {
      const cases = [
        [['--all', '--next', '902'], "Can't use --all with --next."],
        [['--all', '--limit', '5'], "Can't use --all with --limit."],
        [['-a', '-n', '5'], "Can't use --all with --limit."],
        [
          ['--all', '--next', '902', '--limit', '5'],
          "Can't use --all with --next or --limit.",
        ],
      ] as const;

      it.each(cases)('rejects %j before any request', async (args, message) => {
        useUser();
        useTeams('team_dummy');
        const requests = useApi(numbered(150));
        const fetch = vi.spyOn(client, 'fetch');
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', ...args);
        expect(await projects(client)).toBe(2);

        expect(fetch).not.toHaveBeenCalled();
        expect(requests).toEqual([]);
        expect(client.stdout.getFullOutput()).toBe('');
        expect(client.stderr.getFullOutput()).toMatch(
          new RegExp(
            `^. ${message.replace(/\./g, '\\.')} --all shows every page\\.\n` +
              '\n' +
              '  See all options:\n' +
              '    vercel project list --help\n$'
          )
        );
      });

      it.each(
        cases
      )('rejects %j with one JSON error document for --json', async (args, message) => {
        useUser();
        useTeams('team_dummy');
        const fetch = vi.spyOn(client, 'fetch');

        client.setArgv('project', 'ls', ...args, '--json');
        expect(await projects(client)).toBe(2);

        expect(fetch).not.toHaveBeenCalled();
        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        expect(stderr.trim().split('\n')).toHaveLength(1);
        expect(JSON.parse(stderr)).toMatchObject({
          status: 'error',
          reason: 'invalid_arguments',
          message: `${message} --all shows every page.`,
          next: [
            {
              command: 'vercel project list --help',
              argv: ['vercel', 'project', 'list', '--help'],
              when: 'See all options',
            },
          ],
        });
      });

      it('rejects them with the JSON error document for a detected agent', async () => {
        useUser();
        useTeams('team_dummy');
        const fetch = vi.spyOn(client, 'fetch');
        client.isAgent = true;
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.stdout.isTTY = false;
        client.stderr.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--limit', '5');
        expect(await projects(client)).toBe(2);

        expect(fetch).not.toHaveBeenCalled();
        expect(client.stdout.getFullOutput()).toBe('');
        expect(errorDocument()).toMatchObject({
          status: 'error',
          reason: 'invalid_arguments',
          message: "Can't use --all with --limit. --all shows every page.",
        });
      });

      it('still lists one page for --limit and --next without --all', async () => {
        useUser();
        useTeams('team_dummy');
        const requests = useApi(numbered(150));

        client.setArgv(
          'project',
          'ls',
          '--limit',
          '5',
          '--next',
          '902',
          '--json'
        );
        expect(await projects(client)).toBe(0);

        expect(jsonNames()).toEqual([
          'site-99',
          'site-100',
          'site-101',
          'site-102',
          'site-103',
        ]);
        expect(requests).toEqual([
          { limit: '5', latestDeployments: '0', until: '902' },
        ]);
      });
    });

    describe('when a later page fails', () => {
      it('prints no projects, and reports how many it read', async () => {
        useUser();
        useTeams('team_dummy');
        const requests = useApi(numbered(250), laterPages(FORBIDDEN));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all', '--query', 'site');
        expect(await projects(client)).toBe(1);

        expect(requests).toHaveLength(2);
        // No header row and no rows: a part of the list can't look complete.
        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          ' Failed to list every project. The list stopped after 100 projects.\n' +
            '  The Vercel API returned HTTP status 403.\n' +
            '  The command printed no projects.\n' +
            '\n' +
            '  Run the command again:\n' +
            '    vercel project ls --all --query site\n'
        );
        expect(stderr).not.toContain('Projects found');
        expect(stderr).not.toContain('site-0');
        // The message of the API is remote text. It stays out of the report.
        expect(stderr).not.toContain('Not authorized');
      });

      it('prints no projects on a terminal', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages(FORBIDDEN));

        client.setArgv('project', 'ls', '--all');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        expect(client.stderr.getFullOutput()).toContain(
          'Failed to list every project. The list stopped after 100 projects.'
        );
      });

      it('writes one JSON error document and an empty stdout for --json', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages(FORBIDDEN));

        client.setArgv('project', 'ls', '--all', '--query', 'site', '--json');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        expect(errorDocument()).toMatchObject({
          status: 'error',
          reason: 'api_error',
          message:
            'Failed to list every project. The list stopped after 100 projects.',
          hint: 'The Vercel API returned HTTP status 403. The command printed no projects.',
          next: [
            {
              command: 'vercel project ls --all --query site --json',
              argv: [
                'vercel',
                'project',
                'ls',
                '--all',
                '--query',
                'site',
                '--json',
              ],
              when: 'Run the command again',
            },
          ],
          // `next` is null: the same query starts again from the first page.
          data: {
            rowsFetched: 100,
            pagination: { next: null },
            httpStatus: 403,
          },
        });
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('site-0');
        expect(stderr).not.toContain('Not authorized');
      });

      it('writes the JSON error document for a detected agent', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages(FORBIDDEN));
        client.isAgent = true;
        client.nonInteractive = true;
        client.stdin.isTTY = false;
        client.stdout.isTTY = false;
        client.stderr.isTTY = false;

        client.setArgv('project', 'ls', '--all');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        expect(errorDocument()).toMatchObject({
          reason: 'api_error',
          next: [
            {
              command: 'vercel project ls --all',
              when: 'Run the command again',
            },
          ],
          data: { rowsFetched: 100, pagination: { next: null } },
        });
      });

      it('fails when the request that reads the newest page again fails', async () => {
        useUser();
        useTeams('team_dummy');
        // Requests 1 to 3 read all 250 projects. Request 4 looks for projects
        // that changed in that time.
        const requests = useApi(numbered(250), request =>
          request === 4 ? FORBIDDEN : undefined
        );
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all');
        expect(await projects(client)).toBe(1);

        expect(requests).toHaveLength(4);
        expect(client.stdout.getFullOutput()).toBe('');
        expect(client.stderr.getFullOutput()).toContain(
          'Failed to list every project. The list stopped after 250 projects.'
        );
      });

      it.each([
        ['a response with no projects field', { json: {} }],
        ['a response that is not JSON', { text: '<html>body-of-page</html>' }],
      ])('gives one plain sentence for %s', async (_case, response) => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages(response));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '--all');
        expect(await projects(client)).toBe(1);

        expect(client.stdout.getFullOutput()).toBe('');
        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          ' Failed to list every project. The list stopped after 100 projects.\n' +
            '  A request for more projects failed.\n' +
            '  The command printed no projects.\n' +
            '\n' +
            '  Run the command again:\n' +
            '    vercel project ls --all\n'
        );
        // No JavaScript error text and no part of the response.
        expect(stderr).not.toMatch(
          /TypeError|undefined|Cannot read|SyntaxError|Unexpected token|body-of-page|\bat .*:\d+/
        );
      });

      it('gives one plain sentence in the JSON error document too', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages({ json: {} }));

        client.setArgv('project', 'ls', '--all', '--json');
        expect(await projects(client)).toBe(1);

        const document = errorDocument();
        expect(document).toMatchObject({
          reason: 'api_error',
          hint: 'A request for more projects failed. The command printed no projects.',
          data: { rowsFetched: 100, pagination: { next: null } },
        });
        expect(document.data).not.toHaveProperty('httpStatus');
        expect(JSON.stringify(document)).not.toMatch(
          /TypeError|undefined|Cannot read/
        );
      });

      describe('more than one page of projects with one update time', () => {
        // The API can't list past the first 100 of them.
        const sameTime = () => numbered(150, () => ({ updatedAt: 200 }));
        const CAUSE =
          "More projects than one page (100) have the same update time. The Vercel API can't list all of them.";

        it('says so, and points to a search', async () => {
          useUser();
          useTeams('team_dummy');
          const requests = useApi(sameTime());
          client.stdout.isTTY = false;

          client.setArgv('project', 'ls', '--all', '--scope', 'acme');
          expect(await projects(client)).toBe(1);

          expect(requests.map(request => request.until)).toEqual([
            undefined,
            '201',
          ]);
          expect(client.stdout.getFullOutput()).toBe('');
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain(
            ' Failed to list every project. The list stopped after 100 projects.\n' +
              `  ${CAUSE}\n` +
              '  The command printed no projects.\n' +
              '\n' +
              '  List fewer projects with a search:\n' +
              '    vercel project ls --all --scope acme --query <TEXT>\n'
          );
          // No command that returns a part of the list without a warning.
          expect(stderr).not.toContain('--limit');
          expect(stderr).not.toContain('--next');
          expect(stderr).not.toMatch(/cursor|Pagination/);
        });

        it('replaces the search of the run in the command for JSON', async () => {
          useUser();
          useTeams('team_dummy');
          useApi(sameTime());

          client.setArgv(
            'project',
            'ls',
            '--all',
            '--query',
            'site',
            '--scope',
            'acme',
            '--json'
          );
          expect(await projects(client)).toBe(1);

          expect(client.stdout.getFullOutput()).toBe('');
          expect(errorDocument()).toMatchObject({
            status: 'error',
            reason: 'api_error',
            message:
              'Failed to list every project. The list stopped after 100 projects.',
            hint: `${CAUSE} The command printed no projects.`,
            next: [
              {
                command:
                  'vercel project ls --all --scope acme --json --query <TEXT>',
                argv: [
                  'vercel',
                  'project',
                  'ls',
                  '--all',
                  '--scope',
                  'acme',
                  '--json',
                  '--query',
                  '<TEXT>',
                ],
                when: 'Replace <TEXT> with a search that matches fewer projects',
              },
            ],
            data: { rowsFetched: 100, pagination: { next: null } },
          });
        });
      });

      describe('a project on a full page with no usable update time', () => {
        it.each([
          ['null', null],
          ['0', 0],
          ['a string', '2026-11-01T00:00:00.000Z'],
        ])('stops the list for %s', async (_case, updatedAt) => {
          useUser();
          useTeams('team_dummy');
          const firstPage = numbered(100).map(project => ({
            ...defaultProject,
            ...project,
          }));
          (firstPage[40] as { updatedAt: unknown }).updatedAt = updatedAt;
          // The first page is full, so 150 more projects follow it.
          const requests = useApi(numbered(250), request =>
            request === 1
              ? {
                  json: {
                    projects: firstPage,
                    pagination: { count: 100, next: 901, prev: null },
                  },
                }
              : undefined
          );
          client.stdout.isTTY = false;

          client.setArgv('project', 'ls', '--all', '--scope', 'acme');
          expect(await projects(client)).toBe(1);

          expect(requests).toHaveLength(1);
          // Not the first 100 of the 250 projects with exit code 0.
          expect(client.stdout.getFullOutput()).toBe('');
          expect(client.stderr.getFullOutput()).toContain(
            ' Failed to list every project. The list stopped after 100 projects.\n' +
              "  The Vercel API returned a project with no update time, so the command can't find the next page.\n" +
              '  The command printed no projects.\n' +
              '\n' +
              '  List fewer projects with a search:\n' +
              '    vercel project ls --all --scope acme --query <TEXT>\n'
          );
        });

        it('writes the JSON error document', async () => {
          useUser();
          useTeams('team_dummy');
          const firstPage = numbered(100, i => ({
            updatedAt: i === 40 ? 0 : 1000 - i,
          })).map(project => ({ ...defaultProject, ...project }));
          useApi(numbered(250), request =>
            request === 1
              ? {
                  json: {
                    projects: firstPage,
                    pagination: { count: 100, next: 901, prev: null },
                  },
                }
              : undefined
          );

          client.setArgv('project', 'ls', '--all', '--json');
          expect(await projects(client)).toBe(1);

          expect(client.stdout.getFullOutput()).toBe('');
          expect(errorDocument()).toMatchObject({
            status: 'error',
            reason: 'api_error',
            hint: "The Vercel API returned a project with no update time, so the command can't find the next page. The command printed no projects.",
            data: { rowsFetched: 100, pagination: { next: null } },
          });
        });
      });

      it('has one sentence for each cause that stops the list', () => {
        const sentences = (
          [
            'same-update-time',
            'no-update-time',
            'no-next-page',
            'page-cap',
          ] as const
        ).map(kind => {
          client.reset();
          client.setArgv('project', 'ls', '--all', '--scope', 'acme');
          expect(
            reportIncompleteList(
              client,
              false,
              client.argv,
              new IncompleteProjectListError(kind, 100000)
            )
          ).toBe(1);
          const stderr = client.stderr.getFullOutput();
          expect(stderr).toContain(
            ' Failed to list every project. The list stopped after 100,000 projects.\n'
          );
          expect(stderr).toContain(
            '  List fewer projects with a search:\n' +
              '    vercel project ls --all --scope acme --query <TEXT>\n'
          );
          return stderr.split('\n')[1];
        });

        expect(sentences).toEqual([
          "  More projects than one page (100) have the same update time. The Vercel API can't list all of them.",
          "  The Vercel API returned a project with no update time, so the command can't find the next page.",
          '  The Vercel API did not return the next page of the list.',
          '  The list has more than 1,000 pages.',
        ]);
      });

      it('gives the same report for a first page that fails as a list of one page', async () => {
        // What the entry point prints for the error that the command throws.
        async function report(...args: string[]) {
          client.reset();
          useUser({ id: 'user_1', username: 'tester' });
          useTeams('team_dummy');
          const requests = useApi(numbered(250), () => FORBIDDEN);
          client.stdout.isTTY = false;
          client.setArgv('project', 'ls', ...args);
          const error = await projects(client).then(
            () => undefined,
            (thrown: unknown) => thrown
          );
          expect(error).toMatchObject({ status: 403 });
          printError(error, client);
          return {
            requests: requests.length,
            stdout: client.stdout.getFullOutput(),
            stderr: client.stderr.getFullOutput(),
          };
        }

        const onePage = await report();
        const allPages = await report('--all');

        expect(allPages).toEqual(onePage);
        expect(allPages.requests).toBe(1);
        expect(allPages.stdout).toBe('');
        expect(allPages.stderr).toContain('Not authorized');
        expect(allPages.stderr).not.toContain('Failed to list every project');
      });
    });

    describe('the commands to run next', () => {
      // `--scope` and `--team` choose the team. A command without them runs
      // in another team.
      it.each([
        [
          ['project', 'ls', '--scope', 'acme'],
          'vercel project ls --scope acme',
        ],
        [['project', 'ls', '--team', 'acme'], 'vercel project ls --team acme'],
        [['project', 'ls', '-S', 'acme'], 'vercel project ls -S acme'],
        [
          ['--scope', 'acme', 'project', 'ls'],
          'vercel --scope acme project ls',
        ],
        // The list is the default subcommand. An option of the list needs
        // `list` after the group name.
        [['projects', '--scope=acme'], 'vercel projects list --scope=acme'],
        [['project', '--team', 'acme'], 'vercel project list --team acme'],
        [['--scope', 'acme', 'projects'], 'vercel --scope acme projects list'],
      ])('keep the team of %j', async (args, command) => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(30));
        client.stdout.isTTY = false;

        client.setArgv(...args);
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toEqual(siteNames(20));
        expect(client.stderr.getFullOutput()).toContain(
          `  Next page:\n    ${command} --next=981\n` +
            '\n' +
            `  All pages:\n    ${command} --all\n`
        );
      });

      describe('run when they go back into the command', () => {
        /** Runs `vercel <args>` against 30 projects. */
        async function run(args: string[]) {
          client.reset();
          useUser();
          useTeams('team_dummy');
          useApi(numbered(30));
          client.stdout.isTTY = false;
          client.setArgv(...args);
          const exitCode = await projects(client);
          return {
            exitCode,
            stderr: client.stderr.getFullOutput(),
            names: exitCode === 0 ? tableNames() : [],
          };
        }

        /** The arguments of the command that stderr gives below `label`. */
        function printed(stderr: string, label: string) {
          const match = stderr.match(
            new RegExp(`  ${label}:\\n    vercel (.+)\\n`)
          );
          assert(match, `no ${label} command in: ${stderr}`);
          return match[1].split(' ');
        }

        it.each([
          [['project', 'ls']],
          [['project', 'ls', '--scope', 'acme', '--limit', '20']],
          // No subcommand: the list is the default one.
          [['project']],
          [['projects', '--scope=acme']],
          [['--scope', 'acme', 'projects']],
          // `--no-all` is the same as no `--all`.
          [['project', 'ls', '--no-all', '--limit', '20']],
        ])('%j', async args => {
          const first = await run(args);
          expect(first.exitCode).toBe(0);
          expect(first.names).toEqual(siteNames(20));

          const nextPage = await run(printed(first.stderr, 'Next page'));
          expect(nextPage.exitCode).toBe(0);
          expect(nextPage.names).toEqual(siteNames(30).slice(20));
          expect(nextPage.stderr).not.toContain('Next page');

          const allPages = await run(printed(first.stderr, 'All pages'));
          expect(allPages.exitCode).toBe(0);
          expect(allPages.names).toEqual(siteNames(30));
          expect(allPages.stderr).not.toContain('Next page');
        });

        it('leave --no-all out of the command for all pages', async () => {
          const { stderr } = await run([
            'project',
            'ls',
            '--no-all',
            '--limit',
            '20',
          ]);

          expect(stderr).toContain(
            '  Next page:\n    vercel project ls --no-all --limit 20 --next=981\n' +
              '\n' +
              '  All pages:\n    vercel project ls --all\n'
          );
        });
      });

      it('keep the team after a later page fails', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(250), laterPages(FORBIDDEN));
        client.stdout.isTTY = false;

        client.setArgv(
          'project',
          'ls',
          '--all',
          '--team',
          'acme',
          '--token',
          'secret-token'
        );
        expect(await projects(client)).toBe(1);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          '  Run the command again:\n    vercel project ls --all --team acme\n'
        );
        expect(stderr).not.toContain('secret-token');
      });

      it('quote a value that a shell reads, and leave out a token', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(30, i => ({ name: `my app; id ${i}` })));
        client.stdout.isTTY = false;

        client.setArgv(
          'project',
          'ls',
          '--query',
          'my app; id',
          '--scope',
          'acme',
          '--token',
          'secret-token'
        );
        expect(await projects(client)).toBe(0);

        const stderr = client.stderr.getFullOutput();
        expect(stderr).toContain(
          "  Next page:\n    vercel project ls --query 'my app; id' --scope acme --next=981\n" +
            '\n' +
            "  All pages:\n    vercel project ls --query 'my app; id' --scope acme --all\n"
        );
        expect(stderr).not.toContain('secret-token');
        expect(stderr).not.toContain('--token');
      });

      it('quote the value and leave out the token in the JSON error document', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(
          numbered(250, i => ({ name: `my app; id ${i}` })),
          laterPages(FORBIDDEN)
        );

        client.setArgv(
          'project',
          'ls',
          '--all',
          '--query',
          'my app; id',
          '--scope',
          'acme',
          '--token',
          'secret-token',
          '--json'
        );
        expect(await projects(client)).toBe(1);

        expect(errorDocument().next).toEqual([
          {
            command:
              "vercel project ls --all --query 'my app; id' --scope acme --json",
            argv: [
              'vercel',
              'project',
              'ls',
              '--all',
              '--query',
              'my app; id',
              '--scope',
              'acme',
              '--json',
            ],
            when: 'Run the command again',
          },
        ]);
        expect(client.stderr.getFullOutput()).not.toContain('secret-token');
        expect(client.stdout.getFullOutput()).toBe('');
      });

      it('give the command for all pages without --limit', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(8, () => ({ nodeVersion: '18.x' })));
        client.stdout.isTTY = false;

        client.setArgv(
          'project',
          'ls',
          '--query',
          'site',
          '--limit',
          '5',
          '--update-required'
        );
        expect(await projects(client)).toBe(0);

        expect(client.stderr.getFullOutput()).toContain(
          '  Next page:\n' +
            '    vercel project ls --query site --limit 5 --update-required --next=996\n' +
            '\n' +
            '  All pages:\n' +
            '    vercel project ls --query site --update-required --all\n'
        );
      });

      it('give the command for all pages without -n', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(8));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls', '-n', '5');
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toEqual(siteNames(5));
        expect(client.stderr.getFullOutput()).toContain(
          '  Next page:\n    vercel project ls -n 5 --next=996\n' +
            '\n' +
            '  All pages:\n    vercel project ls --all\n'
        );
      });

      it('are absent when the list has no next page', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(8));
        client.stdout.isTTY = false;

        client.setArgv('project', 'ls');
        expect(await projects(client)).toBe(0);

        expect(tableNames()).toEqual(siteNames(8));
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('Next page');
        expect(stderr).not.toContain('All pages');
        expect(stderr).not.toContain('--all');
      });

      it('are absent with --json, which has pagination.next', async () => {
        useUser();
        useTeams('team_dummy');
        useApi(numbered(30));

        client.setArgv('project', 'ls', '--json');
        expect(await projects(client)).toBe(0);

        const result = jsonResult();
        expect(jsonNames()).toEqual(siteNames(20));
        expect(result.pagination).toEqual({ count: 20, next: 981, prev: null });
        const stderr = client.stderr.getFullOutput();
        expect(stderr).not.toContain('All pages');
        expect(stderr).not.toContain('--all');
      });
    });
  });

  describe('--next cursor', () => {
    function usePagedApi() {
      const queries: Record<string, unknown>[] = [];
      client.scenario.get('/v9/projects', (req, res) => {
        queries.push(req.query);
        res.json({
          projects: [defaultProject],
          pagination: { count: 1, next: 1584722256000 },
        });
      });
      return queries;
    }

    it.each([
      [['--next', '1584722256178']],
      [['--next=1584722256178']],
      [['-N', '1584722256178']],
    ])('sends %j to the API as the same timestamp as before', async args => {
      useUser();
      useTeams('team_dummy');
      const queries = usePagedApi();
      client.setArgv('project', 'ls', ...args);

      expect(await projects(client)).toBe(0);
      expect(queries[0].until).toBe('1584722256178');
      expect(client.stderr.getFullOutput()).toContain(
        '  Next page:\n    vercel project ls --next=1584722256000\n'
      );
    });

    it('warns when the hidden -N is used, and not with --json', async () => {
      useUser();
      useTeams('team_dummy');
      usePagedApi();
      client.setArgv('project', 'ls', '-N', '1584722256178');
      expect(await projects(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '! -N is deprecated. Use --next.'
      );

      client.reset();
      useUser();
      useTeams('team_dummy');
      usePagedApi();
      client.setArgv('project', 'ls', '-N', '1584722256178', '--json');
      expect(await projects(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('deprecated');
      expect(JSON.parse(client.stdout.getFullOutput()).pagination.next).toBe(
        1584722256000
      );
    });

    it('rejects a value that is not a cursor as a usage error', async () => {
      useUser();
      useTeams('team_dummy');
      const queries = usePagedApi();
      client.setArgv('project', 'ls', '--next', 'oops');

      expect(await projects(client)).toBe(2);
      expect(queries).toHaveLength(0);
      expect(client.stderr.getFullOutput()).toContain(
        '--next must be the cursor printed with the previous page.'
      );
    });
  });

  describe('--query', () => {
    // Runs `project ls` with a fresh client, recording the projects request.
    async function run(...args: string[]) {
      client.reset();
      useUser({ id: 'user_1', username: 'tester' });
      useTeams('team_dummy');
      let query: Record<string, unknown> | undefined;
      client.scenario.get('/v9/projects', (req, res) => {
        query = req.query;
        res.json({
          projects: [defaultProject],
          pagination: { count: 1, next: 1584722256178, prev: null },
        });
      });
      client.setArgv('project', 'ls', ...args);
      const exitCode = await projects(client);
      return {
        exitCode,
        query,
        stdout: client.stdout.getFullOutput(),
        stderr: client.stderr.getFullOutput(),
      };
    }

    // JSON output, without the run's timing.
    function json(stdout: string) {
      const { elapsed: _elapsed, ...rest } = JSON.parse(stdout);
      return rest;
    }

    it('searches project names with --query', async () => {
      const result = await run('--query', 'my-app');

      expect(result.exitCode).toBe(0);
      expect(result.query).toMatchObject({ search: 'my-app' });
      expect(result.stderr).not.toContain('deprecated');
      expect(result.stderr).toContain('project ls --query my-app --next');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:list', value: 'ls' },
        { key: 'option:query', value: '[REDACTED]' },
      ]);
    });

    it.each([
      ['--filter', ['--filter', 'my-app']],
      ['-f', ['-f', 'my-app']],
    ])('still accepts %s, with one warning that names --query', async (typed, oldArgs) => {
      const now = await run('--query', 'my-app');
      const before = await run(...oldArgs);

      expect(before.exitCode).toBe(now.exitCode);
      expect(before.query).toEqual(now.query);
      expect(before.stdout).toBe(now.stdout);
      expect(before.stderr.match(/deprecated/g)).toHaveLength(1);
      expect(before.stderr).toContain(
        `! ${typed} is deprecated. Use --query.\n`
      );
      expect(before.stderr).toContain('project ls --query my-app --next');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:list', value: 'ls' },
        { key: 'option:filter', value: '[REDACTED]' },
      ]);
    });

    it('keeps -f mixed with --filter working, with the last value', async () => {
      const result = await run('-f', 'one', '--filter', 'two');

      expect(result.exitCode).toBe(0);
      expect(result.query).toMatchObject({ search: 'two' });
      expect(result.stderr.match(/deprecated/g)).toHaveLength(1);
    });

    it('puts the warning in the JSON warnings list instead of on stderr', async () => {
      const now = await run('--query', 'my-app', '--json');
      const before = await run('--filter', 'my-app', '--json');

      expect(before.exitCode).toBe(0);
      expect(before.query).toEqual(now.query);
      expect(json(now.stdout)).not.toHaveProperty('warnings');
      expect(json(before.stdout)).toEqual({
        ...json(now.stdout),
        warnings: [
          {
            reason: 'deprecated',
            message: '--filter is deprecated. Use --query.',
          },
        ],
      });
      expect(before.stderr).not.toContain('deprecated');
    });

    it.each([
      [['--query', 'a', '--filter', 'b'], "Can't use --query with --filter."],
      [['--query', 'a', '-f', 'b'], "Can't use --query with -f."],
    ])('rejects %j before any request', async (args, message) => {
      const result = await run(...args);

      expect(result.exitCode).toBe(2);
      expect(result.stderr).toContain(message);
      expect(result.query).toBeUndefined();
    });
  });
});
