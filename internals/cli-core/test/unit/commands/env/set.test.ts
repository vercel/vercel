import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import fs from 'node:fs/promises';
import path from 'node:path';
import type {
  CustomEnvironment,
  ProjectEnvVariable,
} from '@vercel-internals/types';
import env from '../../../../src/commands/env';
import {
  setupTmpDir,
  setupUnitFixture,
} from '../../../helpers/setup-unit-fixture';
import { readJsonResult } from '../../../helpers/read-json-output';
import output from '../../../../src/output-manager';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { createTeam, useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { TEAM_NOT_CHOSEN } from '../../../../src/util/client';

type Project = NonNullable<Parameters<typeof useProject>[0]>;

/** A value that no output can show. */
const MARKER = 'marker-s3cret';
const KEY = `API_KEY=${MARKER}`;
const STAGING = { id: 'env_staging', slug: 'staging' } as CustomEnvironment;
const SECRET = { type: 'sensitive', visibility: 'secret' };
const CONFIG = { type: 'encrypted', visibility: 'config' };

const existingEnv = (key: string, target: string[], gitBranch?: string) =>
  ({
    id: key,
    key,
    type: 'encrypted',
    target,
    gitBranch,
  }) as ProjectEnvVariable;

describe('env set', () => {
  /** Each POST that the command sent. */
  let sent: Array<{
    query: Record<string, unknown>;
    body: Array<Record<string, unknown>>;
  }>;
  /** The answer to the POST. The default is `201` with nothing refused. */
  let answer: { status: number; json: unknown } | undefined;

  /** Mocks the project. The route for the list body is registered first. */
  function useEnvProject(
    existing: ProjectEnvVariable[] = [],
    project: Partial<Project> = {}
  ) {
    const merged = {
      ...defaultProject,
      id: 'vercel-env-pull',
      name: 'vercel-env-pull',
      customEnvironments: [STAGING],
      ...project,
    };
    client.scenario.post(`/v10/projects/${merged.id}/env`, (req, res) => {
      sent.push({ query: req.query, body: req.body });
      const { status, json } = answer ?? {
        status: 201,
        json: { created: req.body, failed: [] },
      };
      res.status(status).json(json);
    });
    useProject(merged, existing);
  }

  function run(...args: string[]) {
    client.setArgv('env', 'set', ...args);
    return env(client);
  }

  const stderr = () => stripAnsi(client.stderr.getFullOutput());
  const writeFile = (name: string, content: string) =>
    fs.writeFile(path.join(client.cwd, name), content);

  beforeEach(() => {
    vi.restoreAllMocks();
    sent = [];
    answer = undefined;
    useUser();
    useTeams('team_dummy');
    client.cwd = setupUnitFixture('vercel-env-pull');
  });

  it('sets the arguments with one request, and prints the receipt and the names', async () => {
    useEnvProject();
    client.stdout.isTTY = false;

    await expect(
      run('K1=V1', 'K2=V2', '--environment', 'production', '--force')
    ).resolves.toBe(0);

    expect(sent).toHaveLength(1);
    expect(sent[0].query).toMatchObject({ upsert: 'true' });
    expect(sent[0].body).toEqual([
      { ...SECRET, target: ['production'], key: 'K1', value: 'V1' },
      { ...SECRET, target: ['production'], key: 'K2', value: 'V2' },
    ]);
    expect(stderr()).toMatch(/✓ Set\s+2 Environment Variables/);
    expect(stderr()).toMatch(/Added\s+K1, K2/);
    expect(stderr()).not.toContain('Replaced');
    expect(stderr()).toMatch(/Project\s+\S+\/vercel-env-pull/);
    expect(stderr()).toMatch(/Environments\s+Production/);
    expect(stderr()).toMatch(/Type\s+Secret/);
    expect(client.stdout.getFullOutput()).toBe('K1\nK2\n');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:set', value: 'set' },
      { key: 'argument:variable', value: '[REDACTED]' },
      { key: 'option:environment', value: '[REDACTED]' },
      { key: 'flag:force', value: 'TRUE' },
    ]);
  });

  it('shows no project ID in the lines of --debug', async () => {
    // The ID is not the name, which the receipt shows.
    useEnvProject([], { id: 'prj_private', name: 'vercel-env-pull' });
    // The spy calls the real function, so the lines are also on stderr.
    const debug = vi.spyOn(output, 'debug');

    // A custom environment adds the read of the custom environments.
    await expect(run('A=1', '-e', 'staging', '--debug')).resolves.toBe(0);

    const lines = debug.mock.calls.map(([line]) => stripAnsi(String(line)));
    // The project lookup, the two reads and the write.
    expect(lines.filter(line => line.endsWith('/<redacted>'))).toHaveLength(4);
    expect(lines.join('\n')).not.toContain('prj_private');
    expect(stderr()).not.toContain('prj_private');
  });

  it('sets a name with a public prefix as Config, as `env add` does', async () => {
    useEnvProject();

    await expect(
      run('NEXT_PUBLIC_URL=u', 'TOKEN=t', '-e', 'production', '--json')
    ).resolves.toBe(0);

    expect(sent[0].body).toMatchObject([
      { key: 'NEXT_PUBLIC_URL', ...CONFIG },
      { key: 'TOKEN', ...SECRET },
    ]);
    expect(
      JSON.parse(client.stdout.getFullOutput()).results.map(
        ({ name, type }: { name: string; type: string }) => [name, type]
      )
    ).toEqual([
      ['NEXT_PUBLIC_URL', 'config'],
      ['TOKEN', 'secret'],
    ]);
  });

  it.each([
    '--file',
    '--from-file',
    'stdin',
  ])('reads NAME=VALUE lines from %s', async source => {
    useEnvProject();
    // `F` has a line break in the form that `vercel env pull` writes.
    const lines = `# comment\n\nA=plain\r\n  B = "quoted # value"  \nC='single'\nD=\nE=a=b\nF="a\\nb"\n`;
    let exitCode: Promise<number>;
    if (source === 'stdin') {
      client.stdin.isTTY = false;
      exitCode = run('ARG=1', '--file', '-', '-e', 'preview');
      client.stdin.end(lines);
    } else {
      await writeFile('batch.env', lines);
      exitCode = run('ARG=1', source, 'batch.env', '-e', 'preview');
    }

    await expect(exitCode).resolves.toBe(0);

    expect(sent[0].query).not.toHaveProperty('upsert');
    expect(sent[0].body.map(({ key, value }) => [key, value])).toEqual([
      ['ARG', '1'],
      ['A', 'plain'],
      ['B', 'quoted # value'],
      ['C', 'single'],
      ['D', ''],
      ['E', 'a=b'],
      ['F', 'a\nb'],
    ]);
  });

  it.each([
    ['Line 2: not in the NAME=VALUE form.', `A=1\n${MARKER}`],
    ['Line 3: the name is not valid.', `\n# c\n1BAD=${MARKER}`],
    ['Line 1: the name is not valid.', `export A=${MARKER}`],
    ['Line 1: the value must end at its closing', `A="${MARKER}" # c`],
    ['Line 2: the value must end at its closing', `A=1\nB='${MARKER}`],
    ['Line 1: a value with " #" must be in quotes.', `A=${MARKER} # c`],
  ])('refuses a file line by its number: %s', async (message, content) => {
    useEnvProject();
    await writeFile('bad.env', content);

    await expect(run('--file', 'bad.env', '-e', 'preview')).resolves.toBe(2);

    expect(sent).toHaveLength(0);
    expect(stderr()).toContain(message);
    expect(stderr()).not.toContain(MARKER);
  });

  it.each([
    ['Argument 1: the name is not valid.', `1BAD=${MARKER} -e preview`],
    ['Argument 2: not in the NAME=VALUE form.', `A=1 ${MARKER} -e preview`],
    ['The name A is given more than one time.', 'A=1 B=2 A=3 -e preview'],
    // The form of a suggested command, which hides each value.
    [
      'Argument 2: give the value in place of <VALUE>.',
      'A=1 B=<VALUE> -e preview',
    ],
    ['Give NAME=VALUE arguments or --file <PATH>.', '-e preview'],
    ['--environment is required.', 'A=1'],
    ['The `--type` option accepts', 'A=1 -e preview --type plain'],
    [
      'A name with a public prefix cannot be a Secret: VITE_B.',
      'A=1 VITE_B=2 -e preview --type secret',
    ],
    ['A Git branch can only be set', 'A=1 -e production --git-branch x'],
    ["Can't use --file with --from-file.", '--file a --from-file b -e preview'],
    ["Can't read --file (ENOENT).", `--file ${KEY} -e preview`],
    ["Can't read --file - from a terminal.", '--file - -e preview'],
  ])('refuses the input before any request: %s', async (message, argv) => {
    useEnvProject();
    const fetch = vi.spyOn(client, 'fetch');

    await expect(run(...argv.split(' '))).resolves.toBe(2);

    expect(fetch).not.toHaveBeenCalled();
    expect(stderr()).toContain(message);
    expect(stderr()).not.toContain(MARKER);
  });

  it('refuses an environment that the project does not have', async () => {
    useEnvProject();

    await expect(run('A=1', '-e', `B=${MARKER}`)).resolves.toBe(2);

    expect(sent).toHaveLength(0);
    expect(stderr()).toContain(
      'Valid environments: production, preview, development, staging.'
    );
    expect(stderr()).not.toContain(MARKER);
  });

  describe('a name that exists', () => {
    const existing = [
      existingEnv('OLD', ['production', 'preview']),
      existingEnv('BRANCH', ['preview'], 'feat'),
      existingEnv('DEV', ['development']),
    ];
    const args = ['OLD=1', 'NEW=2', 'BRANCH=3', 'DEV=4', '-e', 'preview'];

    it('stops the run before any write without --force', async () => {
      useEnvProject(existing);
      client.nonInteractive = true;

      await expect(run(...args)).resolves.toBe(1);

      expect(sent).toHaveLength(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
        status: 'error',
        reason: 'conflict',
        message:
          "Can't set Environment Variables without --force. The same environment already has: OLD.",
      });
    });

    it('is replaced with --force', async () => {
      useEnvProject(existing);

      await expect(run(...args, '--force')).resolves.toBe(0);

      expect(sent[0].query).toMatchObject({ upsert: 'true' });
      expect(stderr()).toMatch(/Added\s+NEW, BRANCH, DEV/);
      expect(stderr()).toMatch(/Replaced\s+OLD/);
    });
  });

  describe('a variable that the API refused', () => {
    beforeEach(() => {
      // The API puts the value in the entry too.
      const error = { code: 'ENV_CONFLICT', envVarKey: 'BAD', value: MARKER };
      answer = { status: 201, json: { created: [], failed: [{ error }] } };
    });

    it('is reported by name with the code of the API', async () => {
      useEnvProject();

      await expect(run('GOOD=1', 'BAD=2', '-e', 'preview')).resolves.toBe(1);

      expect(stderr()).toContain(
        'Set 1 of 2 Environment Variables. The API refused: BAD (ENV_CONFLICT).'
      );
      expect(stderr()).not.toContain(MARKER);
    });

    it('is an entry of the one --json document', async () => {
      useEnvProject([existingEnv('OLD', ['preview'])]);
      const args = ['OLD=1', 'NEW=2', 'BAD=3', '-e', 'preview,staging'];

      await expect(run(...args, '--force', '--json')).resolves.toBe(1);

      const all = { environments: ['preview', STAGING.id], type: 'secret' };
      const error = { code: 'ENV_CONFLICT' };
      expect(readJsonResult(client)).toEqual({
        results: [
          { ...all, name: 'OLD', outcome: 'replaced' },
          { ...all, name: 'NEW', outcome: 'added' },
          { ...all, name: 'BAD', outcome: 'failed', error },
        ],
        summary: { succeeded: 2, failed: 1, skipped: 0, unknown: 0 },
      });
    });
  });

  it('rejects a linked project outside the team that --scope selects', async () => {
    useEnvProject();
    client.config.currentTeam = 'team_other';

    const args = ['A=1', '-e', 'production', '--scope', 'other-team'];
    await expect(run(...args)).resolves.toBe(1);

    expect(sent).toHaveLength(0);
    expect(stderr()).toMatch(
      /Can't run vercel env set without a project\. --scope selects other-team, and the project of this directory \(\S+ in \S+\) is not in other-team\./
    );
  });

  it('prints the project name of the link as remote text', async () => {
    useEnvProject([], { name: 'app\u0007Forged' });

    await expect(run('A=1', '-e', 'production')).resolves.toBe(0);

    expect(client.stderr.getFullOutput()).not.toContain('\u0007');
  });

  it('counts a variable as saved when the API lists it as created and as failed', async () => {
    useEnvProject();
    const error = { code: 'ENV_POLICY', envVarKey: 'A' };
    answer = {
      status: 201,
      json: { created: [{ key: 'A' }], failed: [{ error }] },
    };

    await expect(run('A=1', '-e', 'production')).resolves.toBe(0);

    expect(stderr()).toMatch(/Added\s+A/);
  });

  it.each([
    '--project',
    '--git-branch',
    '--type',
  ])('refuses a variable as the value of %s and does not repeat it', async option => {
    useEnvProject();
    const args = ['A=1', '-e', 'preview', option, `B=${MARKER}`];

    await expect(run(...args)).resolves.toBe(2);

    expect(sent).toHaveLength(0);
    expect(stderr()).not.toContain(MARKER);
  });

  it('sends the request one time', async () => {
    useEnvProject();
    const fetch = vi.spyOn(client, 'fetch');

    await expect(run('A=1', '-e', 'production')).resolves.toBe(0);

    const post = fetch.mock.calls.find(
      ([, options]) => options?.method === 'POST'
    );
    expect(post?.[1]).toMatchObject({ retry: { retries: 0 } });
  });

  it('prints the error of the API when the API saves nothing', async () => {
    useEnvProject();
    const error = { code: 'BAD_REQUEST', message: 'No variables were created' };
    answer = { status: 400, json: { error } };

    await expect(run('A=1', '-e', 'production')).resolves.toBe(1);

    expect(stderr()).toContain('No variables were created');
  });

  it.each([
    ['-e production', SECRET],
    ['-e development', CONFIG],
    ['-e development,preview', SECRET],
    ['-e development --type secret', SECRET],
    ['-e production --type config', CONFIG],
    ['-e staging -e production', { customEnvironmentIds: [STAGING.id] }],
    [
      '-e preview --git-branch feat',
      { target: ['preview'], gitBranch: 'feat' },
    ],
  ])('with %s sends %j', async (options, expected) => {
    useEnvProject();

    await expect(run('A=1', ...options.split(' '))).resolves.toBe(0);

    expect(sent[0].body).toEqual([expect.objectContaining(expected)]);
  });

  describe.each([
    ['options after the variable', [KEY, '-e', 'preview']],
    ['options before the variable', ['-e', 'preview', KEY]],
    ['"=" and spaces in the value', [`${KEY}=a b ${MARKER}`, '-e', 'preview']],
    ['a file too', [KEY, '--file', 'batch.env', '-e', 'preview']],
  ])('secret safety with %s', (_, args) => {
    /** The outputs that show the value. The JSON documents are in them. */
    const leaks = () =>
      [
        client.stdout.getFullOutput(),
        client.stderr.getFullOutput(),
        JSON.stringify(client.telemetryEventStore.readonlyEvents),
      ].filter(text => text.includes(MARKER));

    it('shows no value in the result', async () => {
      useEnvProject([existingEnv('API_KEY', ['preview'])]);
      await writeFile('batch.env', `FROM_FILE=${MARKER}\n`);

      await expect(run(...args, '--force', '--json')).resolves.toBe(0);

      expect(sent[0].body[0].value).toContain(MARKER);
      expect(readJsonResult(client).results[0].name).toBe('API_KEY');
      expect(leaks()).toEqual([]);
    });

    it('shows no value in the missing-scope recovery of an agent', async () => {
      createTeam('team_two', 'two');
      useEnvProject([], { id: 'p1', name: 'p1' });
      client.cwd = setupTmpDir();
      await writeFile('batch.env', `FROM_FILE=${MARKER}\n`);
      client.isAgent = true;
      client.nonInteractive = true;
      client.ignoresSavedTeam = true;
      client.config.currentTeam = TEAM_NOT_CHOSEN;
      vi.spyOn(process, 'exit').mockImplementation(code => {
        throw new Error(`process.exit(${code})`);
      });

      await expect(run(...args, '--project', 'p1')).rejects.toThrow('exit');

      const document = JSON.parse(client.stdout.getFullOutput());
      expect(document.reason).toBe('missing_scope');
      // The document repeats the command of the run, with no value.
      expect(JSON.stringify(document.next)).toContain("'API_KEY=<VALUE>'");
      expect(leaks()).toEqual([]);
    });
  });
});
