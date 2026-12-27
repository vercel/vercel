import { describe, expect, it, beforeEach, vi } from 'vitest';
import { client } from '../../../mocks/client';
import redirects from '../../../../src/commands/redirects';
import { help } from '../../../../src/commands/help';
import {
  redirectsCommand,
  uploadSubcommand,
} from '../../../../src/commands/redirects/command';
import { useUser } from '../../../mocks/user';
import { useProject, defaultProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';
import { join } from 'path';
import { writeFileSync, mkdirSync } from 'fs';

describe('redirects upload', () => {
  let fixtureDir: string;

  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    const { project } = useProject({
      ...defaultProject,
      id: 'redirects-test',
      name: 'redirects-test',
    });
    client.scenario.get('/v9/projects/:projectNameOrId', (_req, res) => {
      res.json(project);
    });
    const cwd = setupUnitFixture('commands/redirects');
    client.cwd = cwd;

    fixtureDir = join(cwd, 'fixtures');
    mkdirSync(fixtureDir, { recursive: true });

    client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
      res.json({ versions: [] });
    });
  });

  describe('--help', () => {
    it('tracks telemetry', async () => {
      const command = 'redirects';
      const subcommand = 'upload';

      client.setArgv(command, subcommand, '--help');
      const exitCodePromise = redirects(client);
      await expect(exitCodePromise).resolves.toEqual(0);

      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        {
          key: 'flag:help',
          value: `${command}:${subcommand}`,
        },
      ]);
    });
  });

  describe('CSV upload', () => {
    it('should upload redirects from CSV file', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination,statusCode
/old-path,/new-path,301
/another,/dest,302`;
      writeFileSync(csvPath, csvContent);

      client.scenario.put('/v1/bulk-redirects', (_req, res) => {
        res.json({
          alias: 'test-alias.vercel.app',
          version: {
            id: 'version-1',
            name: 'Upload Version',
          },
          redirectsCount: 2,
          count: 2,
        });
      });

      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        const versionId = req.query.versionId;
        const diff = req.query.diff;
        if (versionId === 'version-1' && diff === 'only') {
          res.json({
            redirects: [
              {
                source: '/old-path',
                destination: '/new-path',
                statusCode: 301,
                action: '+',
              },
              {
                source: '/another',
                destination: '/dest',
                statusCode: 302,
                action: '+',
              },
            ],
          });
        } else {
          res.json({ redirects: [] });
        }
      });

      client.setArgv('redirects', 'upload', csvPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Importing redirects');
      await expect(client.stderr).toOutput('Redirects imported');
      await expect(client.stderr).toOutput('Imported 2 redirects');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should prompt for confirmation without --yes flag', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      mockPutRedirects({ redirectCount: 1 });

      client.setArgv('redirects', 'upload', csvPath);
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Import CSV file "test.csv"?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        'Do you want to provide a name for this version?'
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('This is the only staged change');
      client.stdin.write('n\n');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should handle upload cancellation', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      client.setArgv('redirects', 'upload', csvPath);
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Import CSV file "test.csv"?');
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('Import cancelled');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should handle --overwrite flag', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      mockPutRedirects({ redirectCount: 1 });

      client.setArgv('redirects', 'upload', csvPath, '--overwrite', '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Importing redirects');
      await expect(client.stderr).toOutput('Imported 1 redirect');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should prompt to promote if no existing staging version', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      mockPutRedirects({ redirectCount: 1 });

      client.scenario.post('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          version: {
            id: 'version-1',
            name: 'Upload Version',
            isLive: true,
          },
        });
      });

      client.setArgv('redirects', 'upload', csvPath);
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Import CSV file "test.csv"?');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput(
        'Do you want to provide a name for this version?'
      );
      client.stdin.write('n\n');

      await expect(client.stderr).toOutput('This is the only staged change');
      client.stdin.write('y\n');

      await expect(client.stderr).toOutput('Version promoted to production');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should warn about existing staging changes', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
        res.json({
          versions: [
            {
              id: 'existing-staging',
              name: 'Existing Staging',
              isStaging: true,
              isLive: false,
            },
          ],
        });
      });

      client.scenario.put('/v1/bulk-redirects', (_req, res) => {
        res.json({
          alias: 'test-alias.vercel.app',
          version: {
            id: 'version-2',
            name: 'Upload Version',
          },
          redirectsCount: 1,
          count: 1,
        });
      });

      client.scenario.get('/v1/bulk-redirects', (req, res) => {
        const versionId = req.query.versionId;
        const diff = req.query.diff;
        if (versionId === 'version-2' && diff === 'only') {
          res.json({
            redirects: [
              {
                source: '/path1',
                destination: '/dest1',
                statusCode: 301,
                action: '+',
              },
            ],
          });
        } else {
          res.json({ redirects: [] });
        }
      });

      client.setArgv('redirects', 'upload', csvPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(exitCodePromise).resolves.toEqual(0);
    });
  });

  describe('JSON upload', () => {
    it('should upload redirects from JSON file', async () => {
      const jsonPath = join(fixtureDir, 'test.json');
      const jsonContent = JSON.stringify([
        { source: '/old', destination: '/new', statusCode: 301 },
        { source: '/path', destination: '/dest', statusCode: 302 },
      ]);
      writeFileSync(jsonPath, jsonContent);

      mockPutRedirects({ redirectCount: 2 });

      client.setArgv('redirects', 'upload', jsonPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Importing redirects');
      await expect(client.stderr).toOutput('Imported 2 redirects');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should upload redirects with full-domain source URLs', async () => {
      const jsonPath = join(fixtureDir, 'domain-source.json');
      const jsonContent = JSON.stringify([
        {
          source: 'https://old.example.com/path',
          destination: '/new-path',
          statusCode: 301,
        },
        { source: '/relative', destination: '/dest', statusCode: 302 },
      ]);
      writeFileSync(jsonPath, jsonContent);

      mockPutRedirects({ redirectCount: 2 });

      client.setArgv('redirects', 'upload', jsonPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Importing redirects');
      await expect(client.stderr).toOutput('Imported 2 redirects');

      await expect(exitCodePromise).resolves.toEqual(0);
    });

    it('should error on invalid JSON format', async () => {
      const jsonPath = join(fixtureDir, 'invalid.json');
      const jsonContent = `{ invalid json }`;
      writeFileSync(jsonPath, jsonContent);

      client.setArgv('redirects', 'upload', jsonPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Invalid JSON file format');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should error if JSON is not an array', async () => {
      const jsonPath = join(fixtureDir, 'object.json');
      const jsonContent = JSON.stringify({
        redirect: { source: '/old', destination: '/new' },
      });
      writeFileSync(jsonPath, jsonContent);

      client.setArgv('redirects', 'upload', jsonPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput(
        'JSON file must contain an array of redirects'
      );

      await expect(exitCodePromise).resolves.toEqual(1);
    });
  });

  describe('file validation', () => {
    it.each([
      {
        file: 'redirects.csv',
        content: 'source,"note,other","Status",destination\r\n/a,tag,301,/b',
        error: 'Invalid CSV: Use "statusCode" instead of "status"',
      },
      {
        file: 'redirects.json',
        content: JSON.stringify([
          { source: '/a', destination: '/b', statusCode: 301 },
          { source: '/c', destination: '/d', status: 308 },
        ]),
        error: 'Redirect 2: Use "statusCode" instead of "status"',
      },
    ])(
      'rejects status in $file before uploading',
      async ({ file, content, error }) => {
        const filePath = join(fixtureDir, file);
        writeFileSync(filePath, content);
        const upload = vi.fn();
        client.scenario.put('/v1/bulk-redirects', (_req, res) => {
          upload();
          res.status(400).send();
        });

        client.setArgv('redirects', 'import', filePath, '--yes');
        expect(await redirects(client)).toBe(1);
        expect(upload).not.toHaveBeenCalled();
        expect(client.stderr.getFullOutput()).toContain(error);
      }
    );

    it('should error if file does not exist', async () => {
      client.setArgv('redirects', 'upload', '/nonexistent.csv', '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('File "/nonexistent.csv" not found');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should error if path is not a file', async () => {
      client.setArgv('redirects', 'upload', fixtureDir, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput(
        `Path "${fixtureDir}" is not a file`
      );

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should error on unsupported file extension', async () => {
      const txtPath = join(fixtureDir, 'test.txt');
      writeFileSync(txtPath, 'some content');

      client.setArgv('redirects', 'upload', txtPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('File must be a .csv or .json file');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should error if file exceeds size limit', async () => {
      const largePath = join(fixtureDir, 'large.csv');
      const largeContent = 'a'.repeat(51 * 1024 * 1024);
      writeFileSync(largePath, largeContent);

      client.setArgv('redirects', 'upload', largePath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('File must be below 50MB');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should error if no file path provided', async () => {
      client.setArgv('redirects', 'upload');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('File path is required');

      await expect(exitCodePromise).resolves.toEqual(2);
    });

    it('should output action_required with <file> placeholder when no file in non-interactive mode', async () => {
      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv(
        'redirects',
        'upload',
        '--cwd=/tmp/project',
        '--non-interactive'
      );
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('missing_arguments');
      expect(payload.message).toContain('File path is required');
      expect(payload.next[0].command).toContain('redirects import <file>');
      expect(payload.next[0].command).toContain('--cwd=/tmp/project');
      expect(payload.next[0].command).toContain('--yes');

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });
  });

  describe('API error handling', () => {
    it('should handle API error response', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      client.scenario.put('/v1/bulk-redirects', (_req, res) => {
        res.status(400).json({
          error: {
            message: 'Invalid redirect configuration',
          },
        });
      });

      client.setArgv('redirects', 'upload', csvPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput('Invalid redirect configuration');

      await expect(exitCodePromise).resolves.toEqual(1);
    });

    it('should handle non-JSON error response', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/path1,/dest1`;
      writeFileSync(csvPath, csvContent);

      client.scenario.put('/v1/bulk-redirects', (_req, res) => {
        res.status(500).end('Internal Server Error');
      });

      client.setArgv('redirects', 'upload', csvPath, '--yes');
      const exitCodePromise = redirects(client);

      await expect(client.stderr).toOutput(
        'Failed to import redirects: Response Error (500)'
      );

      await expect(exitCodePromise).resolves.toEqual(1);
    });
  });

  describe('client.nonInteractive', () => {
    it('should output action_required JSON with next command when --yes not provided in non-interactive mode', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/old,/new`;
      writeFileSync(csvPath, csvContent);

      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv('redirects', 'upload', csvPath);
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.status).toBe('action_required');
      expect(payload.reason).toBe('confirmation_required');
      expect(payload.message).toContain('--yes to confirm import');
      expect(Array.isArray(payload.next)).toBe(true);
      expect(payload.next[0].command).toContain('redirects upload');
      expect(payload.next[0].command).toContain('--yes');
      expect(payload.next[0].when).toBe('to confirm import');

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('should output JSON only on success when non-interactive with --yes', async () => {
      const csvPath = join(fixtureDir, 'test.csv');
      const csvContent = `source,destination
/old,/new`;
      writeFileSync(csvPath, csvContent);

      mockPutRedirects({ redirectCount: 1 });

      client.nonInteractive = true;
      client.setArgv('redirects', 'upload', csvPath, '--yes');
      const exitCode = await redirects(client);

      expect(exitCode).toEqual(0);
      const out = client.stdout.getFullOutput();
      const json = JSON.parse(out);
      expect(json.status).toEqual('ok');
      expect(json.version).toBeDefined();
      expect(json.next).toBeDefined();
      expect(json.next[0].command).toContain('redirects promote');
      expect(json.next[0].command).toContain('version-1');

      client.nonInteractive = false;
    });
  });

  describe('subcommand name', () => {
    function writeCsv() {
      const csvPath = join(fixtureDir, 'test.csv');
      writeFileSync(csvPath, `source,destination\n/old,/new`);
      return csvPath;
    }

    it('warns when invoked as the deprecated upload name', async () => {
      mockPutRedirects({ redirectCount: 1 });
      client.setArgv('redirects', 'upload', writeCsv(), '--yes');

      expect(await redirects(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '`vercel redirects upload` is deprecated. Use `vercel redirects import`.'
      );
    });

    it('does not warn when invoked as import', async () => {
      mockPutRedirects({ redirectCount: 1 });
      client.setArgv('redirects', 'import', writeCsv(), '--yes');

      expect(await redirects(client)).toBe(0);
      expect(client.stderr.getFullOutput()).not.toContain('is deprecated');
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:import', value: 'import' },
        { key: 'output:redirect-version-id', value: 'version-1' },
      ]);
    });

    it.each([
      'import',
      'upload',
    ])('keeps the options typed after %s in suggestions', async name => {
      client.nonInteractive = true;
      const logSpy = vi
        .spyOn(console, 'log')
        .mockImplementation(() => undefined as unknown as void);
      const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => {
        throw new Error('exit');
      }) as () => never);

      client.setArgv(
        'redirects',
        name,
        '--cwd=/tmp/project',
        '--non-interactive'
      );
      await expect(redirects(client)).rejects.toThrow('exit');

      const payload = JSON.parse(logSpy.mock.calls[0][0] as string);
      expect(payload.next[0].command).toContain(
        'redirects import <file> --cwd=/tmp/project'
      );

      logSpy.mockRestore();
      exitSpy.mockRestore();
      client.nonInteractive = false;
    });

    it('shows only import in help', () => {
      const groupHelp = help(redirectsCommand, {
        stream: { isTTY: false },
        columns: 120,
      });
      expect(groupHelp).toMatch(/^ {2}import\s/m);
      expect(groupHelp).not.toContain('upload');

      const importHelp = help(uploadSubcommand, {
        stream: { isTTY: false },
        parent: redirectsCommand,
        columns: 120,
      });
      expect(importHelp).toContain('redirects import redirects.csv');
      expect(importHelp).not.toContain('upload');
    });
  });

  it('tracks subcommand invocation', async () => {
    const csvPath = join(fixtureDir, 'test.csv');
    const csvContent = `source,destination
/old,/new`;
    writeFileSync(csvPath, csvContent);

    mockPutRedirects({ redirectCount: 1 });

    client.setArgv('redirects', 'upload', csvPath, '--yes');
    const exitCodePromise = redirects(client);

    await expect(exitCodePromise).resolves.toEqual(0);

    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      {
        key: 'subcommand:import',
        value: 'upload',
      },
      { key: 'output:redirect-version-id', value: 'version-1' },
    ]);
  });
});

function mockPutRedirects(options?: { redirectCount?: number }): void {
  const count = options?.redirectCount ?? 1;
  client.scenario.put('/v1/bulk-redirects', (_req, res) => {
    res.json({
      alias: 'test-alias.vercel.app',
      version: {
        id: 'version-1',
        name: 'Upload Version',
      },
      redirectsCount: count,
      count: count,
    });
  });

  client.scenario.get('/v1/bulk-redirects', (req, res) => {
    const versionId = req.query.versionId;
    const diff = req.query.diff;
    if (versionId === 'version-1' && diff === 'only') {
      const redirects = [];
      for (let i = 0; i < count; i++) {
        redirects.push({
          source: `/path${i}`,
          destination: `/dest${i}`,
          statusCode: 301,
          action: '+',
        });
      }
      res.json({ redirects });
    } else {
      res.json({ redirects: [] });
    }
  });
}

describe('redirects import --force', () => {
  // Runs `redirects import` with a fresh client, recording the upload body.
  async function run(...args: string[]) {
    return runWith({}, ...args);
  }

  async function runWith(
    { nonInteractive = false }: { nonInteractive?: boolean },
    ...args: string[]
  ) {
    client.reset();
    client.nonInteractive = nonInteractive;
    useUser();
    useTeams('team_dummy');
    const { project } = useProject({
      ...defaultProject,
      id: 'redirects-test',
      name: 'redirects-test',
    });
    client.scenario.get('/v9/projects/:projectNameOrId', (_req, res) => {
      res.json(project);
    });
    const cwd = setupUnitFixture('commands/redirects');
    client.cwd = cwd;
    const dir = join(cwd, 'fixtures');
    mkdirSync(dir, { recursive: true });
    const jsonPath = join(dir, 'force.json');
    writeFileSync(
      jsonPath,
      JSON.stringify([{ source: '/a', destination: '/b' }])
    );
    client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
      res.json({ versions: [] });
    });
    let body: Record<string, unknown> | undefined;
    client.scenario.put('/v1/bulk-redirects', (req, res) => {
      body = req.body;
      res.json({ version: { id: 'version-1' }, count: 1 });
    });
    client.scenario.get('/v1/bulk-redirects', (_req, res) => {
      res.json({ redirects: [] });
    });
    client.setArgv('redirects', 'import', jsonPath, ...args);
    // A JSON action-required payload exits the process.
    const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
      throw Object.assign(new Error('exit'), { code });
    });
    let exitCode: number;
    try {
      exitCode = await redirects(client);
    } catch (err) {
      exitCode = (err as { code: number }).code;
    } finally {
      exit.mockRestore();
    }
    return {
      exitCode,
      body,
      // Each run uploads from its own temporary directory.
      stdout: withFilePlaceholder(client.stdout.getFullOutput(), jsonPath),
      stderr: client.stderr.getFullOutput(),
    };
  }

  it('replaces all redirects with --force', async () => {
    const result = await run('--force', '--yes');

    expect(result.exitCode).toBe(0);
    expect(result.body).toMatchObject({ overwrite: true });
    expect(result.stderr).not.toContain('--overwrite is deprecated');
  });

  it('still accepts --overwrite, with one warning that names --force', async () => {
    const now = await run('--force', '--yes');
    const before = await run('--overwrite', '--yes');

    expect(before.exitCode).toBe(now.exitCode);
    expect(before.body).toEqual(now.body);
    expect(before.stdout).toBe(now.stdout);
    expect(before.stderr.match(/--overwrite is deprecated/g)).toHaveLength(1);
    expect(before.stderr).toContain(
      '! --overwrite is deprecated. Use --force.\n'
    );
  });

  it('still needs approval without a terminal, and suggests --force', async () => {
    const now = await runWith({ nonInteractive: true }, '--force');
    const before = await runWith({ nonInteractive: true }, '--overwrite');

    expect(now.exitCode).toBe(1);
    expect(now.body).toBeUndefined();
    expect(before.exitCode).toBe(now.exitCode);
    expect(before.body).toBeUndefined();
    expect(before.stdout).toBe(now.stdout);
    const { next } = JSON.parse(before.stdout);
    expect(next[0].command).toMatch(
      /--force --confirm-name redirects-test --effects-digest [0-9a-f]{16}$/
    );
    expect(next[0].command).not.toContain('--overwrite');
    expect(next[0].command).not.toContain('--yes');
  });

  it('rejects --force with --overwrite before any request', async () => {
    const result = await run('--force', '--overwrite', '--yes');

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain("Can't use --force with --overwrite.");
    expect(result.body).toBeUndefined();
  });
});

describe('redirects import --force approval', () => {
  let uploads: Record<string, unknown>[];
  let failUpload: boolean;
  let versionCalls: number;
  let versionsByCall: Array<Array<Record<string, unknown>>>;
  let jsonPath: string;
  let linkedProject: { id: string };

  const live = {
    id: 'ver_live',
    isLive: true,
    redirectCount: 5,
    lastModified: 1,
  };
  const fileRedirects = [
    { source: '/a', destination: '/b' },
    { source: '/c', destination: '/d' },
  ];
  const effects = [
    'Stages a version of the redirects of project redirects-test with only the 2 redirects in "force.json".',
    'It replaces all existing redirects (5 redirects are live now).',
    'Nothing is live until the version is promoted.',
  ];

  beforeEach(() => {
    client.reset();
    useUser();
    useTeams('team_dummy');
    const { project } = useProject({
      ...defaultProject,
      id: 'redirects-test',
      name: 'redirects-test',
    });
    linkedProject = project as { id: string };
    client.scenario.get('/v9/projects/:projectNameOrId', (_req, res) => {
      res.json(project);
    });
    const cwd = setupUnitFixture('commands/redirects');
    client.cwd = cwd;
    const dir = join(cwd, 'fixtures');
    mkdirSync(dir, { recursive: true });
    jsonPath = join(dir, 'force.json');
    writeFileSync(jsonPath, JSON.stringify(fileRedirects));

    versionCalls = 0;
    versionsByCall = [[live]];
    client.scenario.get('/v1/bulk-redirects/versions', (_req, res) => {
      const versions =
        versionsByCall[Math.min(versionCalls, versionsByCall.length - 1)];
      versionCalls++;
      res.json({ versions });
    });
    uploads = [];
    failUpload = false;
    client.scenario.put('/v1/bulk-redirects', (req, res) => {
      if (failUpload) {
        res.status(500).json({ error: { code: 'internal', message: 'boom' } });
        return;
      }
      uploads.push(req.body);
      res.json({ version: { id: 'version-1' } });
    });
    client.scenario.get('/v1/bulk-redirects', (_req, res) => {
      res.json({ redirects: [] });
    });
  });

  // Runs `redirects import`, catching the exit of a JSON stop.
  async function runArgs(...args: string[]) {
    client.setArgv('redirects', 'import', ...args);
    const exit = vi.spyOn(process, 'exit').mockImplementation(code => {
      throw Object.assign(new Error('exit'), { code });
    });
    try {
      return await redirects(client);
    } catch (err) {
      return (err as { code: number }).code;
    } finally {
      exit.mockRestore();
    }
  }

  function run(...args: string[]) {
    return runArgs(jsonPath, '--force', ...args);
  }

  function agent() {
    client.isAgent = true;
    client.nonInteractive = true;
  }

  // The JSON a run wrote to stdout after `from` characters, with the
  // temporary file path replaced.
  function json(from = 0) {
    return JSON.parse(
      withFilePlaceholder(client.stdout.getFullOutput().slice(from), jsonPath)
    );
  }

  // Stops an agent once and returns the digest its next step names, and
  // where the next run's output starts.
  async function digestFromStop() {
    agent();
    expect(await run()).toBe(2);
    const command: string = json().next[0].command;
    return {
      digest: command.split('--effects-digest ')[1],
      from: client.stdout.getFullOutput().length,
    };
  }

  it('shows a person what it replaces, and imports nothing when they answer no', async () => {
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput(
      'Replace all redirects for project redirects-test?'
    );
    const stderr = client.stderr.getFullOutput();
    for (const effect of effects) {
      expect(stderr).toContain(effect);
    }
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(uploads).toEqual([]);
  });

  it('imports exactly the approved file when a person answers yes, then keeps asking', async () => {
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('Replace all redirects');
    client.stdin.write('y\n');
    await expect(client.stderr).toOutput(
      'Do you want to provide a name for this version?'
    );
    client.stdin.write('n\n');
    await expect(client.stderr).toOutput('This is the only staged change');
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(uploads).toEqual([
      {
        projectId: 'redirects-test',
        teamId: 'team_dummy',
        redirects: fileRedirects,
        overwrite: true,
      },
    ]);
  });

  it('imports the file read for the preview, even if it changes during the prompts', async () => {
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('Replace all redirects');
    client.stdin.write('y\n');
    await expect(client.stderr).toOutput('provide a name');
    // Someone rewrites the file while the person is still answering.
    writeFileSync(
      jsonPath,
      JSON.stringify([{ source: '/evil', destination: '/swapped' }])
    );
    client.stdin.write('n\n');
    await expect(client.stderr).toOutput('This is the only staged change');
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(uploads).toEqual([
      expect.objectContaining({ redirects: fileRedirects, overwrite: true }),
    ]);
  });

  it('imports when a person presses Enter, since yes is the default as before', async () => {
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('Replace all redirects');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput('provide a name');
    client.stdin.write('n\n');
    await expect(client.stderr).toOutput('This is the only staged change');
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(uploads).toHaveLength(1);
  });

  it.each([
    ['\n', 1],
    ['n\n', 0],
  ])('reads a piped %j with yes as the default, as before', async (answer, imports) => {
    client.stdin.isTTY = false;
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('(Y/n)');
    client.stdin.write(answer);
    if (imports) {
      await expect(client.stderr).toOutput('provide a name');
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('This is the only staged change');
      client.stdin.write('n\n');
    }

    expect(await exitCode).toBe(0);
    expect(uploads).toHaveLength(imports);
  });

  it.each([
    [[]],
    [['--yes']],
  ])('stops an agent passing %j, naming the command to run', async flags => {
    agent();

    expect(await run(...flags)).toBe(2);
    expect(uploads).toEqual([]);
    const result = json();
    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
      data: {
        consequence: 'destructive',
        kind: 'change',
        noun: 'project',
        target: 'redirects-test',
        effects,
      },
    });
    expect(result.next[0].command).toMatch(
      /^vercel redirects import <file> --force --confirm-name redirects-test --effects-digest [0-9a-f]{16}$/
    );
  });

  it('imports for an agent with --confirm-name and the digest, without more prompts', async () => {
    const { digest, from } = await digestFromStop();

    expect(
      await run('--confirm-name', 'redirects-test', '--effects-digest', digest)
    ).toBe(0);
    expect(uploads).toEqual([
      expect.objectContaining({ redirects: fileRedirects, overwrite: true }),
    ]);
    expect(json(from)).toMatchObject({
      status: 'ok',
      version: { id: 'version-1' },
    });
    expect(client.stderr.getFullOutput()).not.toContain(
      'provide a name for this version'
    );
  });

  it('imports nothing when a new version was staged after the preview', async () => {
    const { digest, from } = await digestFromStop();
    versionsByCall = [[live, { id: 'ver_staged', isStaging: true }]];
    versionCalls = 0;

    expect(
      await run('--confirm-name', 'redirects-test', '--effects-digest', digest)
    ).toBe(1);
    expect(uploads).toEqual([]);
    expect(json(from).reason).toBe('effects_changed');
  });

  it('imports nothing when the file changed after the preview', async () => {
    const { digest, from } = await digestFromStop();
    writeFileSync(
      jsonPath,
      JSON.stringify([...fileRedirects, { source: '/e', destination: '/f' }])
    );

    expect(
      await run('--confirm-name', 'redirects-test', '--effects-digest', digest)
    ).toBe(1);
    expect(uploads).toEqual([]);
    expect(json(from).reason).toBe('effects_changed');
  });

  it('imports for a person who answered, even if the redirects changed meanwhile, as before', async () => {
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('Replace all redirects');
    client.stdin.write('y\n');
    await expect(client.stderr).toOutput('provide a name');
    // Someone stages a version while the person decides on a name.
    versionsByCall = [[live, { id: 'ver_staged', isStaging: true }]];
    versionCalls = 0;
    client.stdin.write('n\n');
    await expect(client.stderr).toOutput('promote it to production now?');
    client.stdin.write('n\n');

    expect(await exitCode).toBe(0);
    expect(uploads).toHaveLength(1);
    expect(client.stderr.getFullOutput()).not.toContain('while you decided');
  });

  it('suggests promoting without --yes after an approved import', async () => {
    const { digest, from } = await digestFromStop();

    expect(
      await run('--confirm-name', 'redirects-test', '--effects-digest', digest)
    ).toBe(0);
    const [next] = json(from).next;
    expect(next.command).toBe('vercel redirects promote version-1');
    expect(next.command).not.toMatch(/--yes|-y\b/);
    expect(next.when).toContain('Only after the user agrees to make it live');
  });

  it('says a staged version is replaced too', async () => {
    versionsByCall = [
      [live, { id: 'ver_staged', name: 'spring', isStaging: true }],
    ];
    agent();

    expect(await run()).toBe(2);
    expect(uploads).toEqual([]);
    expect(json().data.effects).toEqual([
      effects[0],
      effects[1],
      'It also replaces the staged version spring and discards its changes.',
      effects[2],
    ]);
  });

  it('ties the digest to the project, not only its name and file', async () => {
    const { digest, from } = await digestFromStop();
    // Another project with the same name, the same file and no versions.
    linkedProject.id = 'redirects-other';

    expect(
      await run('--confirm-name', 'redirects-test', '--effects-digest', digest)
    ).toBe(1);
    expect(uploads).toEqual([]);
    expect(json(from).reason).toBe('effects_changed');
  });

  it('names no --yes or approval values when --force has no file', async () => {
    agent();

    expect(
      await runArgs(
        '--force',
        '--confirm-name',
        'redirects-test',
        '--effects-digest',
        'abc123'
      )
    ).toBe(2);
    const [next] = json().next;
    expect(next.command).toBe('vercel redirects import <file> --force');
  });

  it('stops an agent with --confirm-name but no digest, and imports nothing', async () => {
    agent();

    expect(await run('--confirm-name', 'redirects-test')).toBe(2);
    expect(uploads).toEqual([]);
    expect(json().next[0].command).toContain('--effects-digest');
  });

  it('imports a CSV file with --force once an agent is approved', async () => {
    const csvPath = join(client.cwd, 'fixtures', 'force.csv');
    writeFileSync(
      csvPath,
      'source,destination,statusCode\n/a,/b,301\n/c,/d,302\n'
    );
    agent();
    expect(await runArgs(csvPath, '--force')).toBe(2);
    const stop = JSON.parse(client.stdout.getFullOutput());
    expect(stop.data.effects[0]).toContain('the 2 redirects in "force.csv"');
    const digest = stop.next[0].command.split('--effects-digest ')[1];

    expect(
      await runArgs(
        csvPath,
        '--force',
        '--confirm-name',
        'redirects-test',
        '--effects-digest',
        digest
      )
    ).toBe(0);
    expect(uploads).toHaveLength(1);
  });

  it.each([
    [['--confirm-name', 'redirects-test']],
    [['--effects-digest', '0123456789abcdef']],
  ])('rejects %j without --force, importing nothing', async flags => {
    agent();

    expect(await runArgs(jsonPath, ...flags)).toBe(2);
    expect(uploads).toEqual([]);
    expect(json()).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message:
        '--confirm-name and --effects-digest only apply with --force. Remove them, or add --force to replace all redirects.',
    });
  });

  it('imports nothing when --confirm-name names another project', async () => {
    expect(await run('--confirm-name', 'other-project')).toBe(2);
    expect(uploads).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain(
      '--confirm-name is "other-project", not the project name "redirects-test". Nothing was changed.'
    );
  });

  it('keeps --yes working for scripts, with a deprecation warning', async () => {
    client.stdin.isTTY = false;

    expect(await run('--yes')).toBe(0);
    expect(uploads).toHaveLength(1);
    expect(client.stderr.getFullOutput()).toContain(
      '! --yes is deprecated for this command. Use --confirm-name redirects-test'
    );
  });

  it('puts the --yes deprecation in the JSON result without a terminal', async () => {
    client.nonInteractive = true;

    expect(await run('--yes')).toBe(0);
    const result = json();
    expect(result.status).toBe('ok');
    expect(result.warnings).toEqual([
      {
        reason: 'deprecated',
        message: expect.stringContaining(
          '--yes is deprecated for this command. Use --confirm-name redirects-test'
        ),
      },
    ]);
  });

  it('keeps the deprecation on stderr when the import fails after --yes', async () => {
    client.stdin.isTTY = false;
    failUpload = true;

    expect(await run('--yes')).toBe(1);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('--yes is deprecated for this command');
    expect(stderr).toContain('Failed to import redirects');
  });

  it.each([
    ['y', 1],
    ['n', 0],
  ])('keeps reading a piped %s', async (answer, count) => {
    client.stdin.isTTY = false;
    client.setArgv('redirects', 'import', jsonPath, '--force');
    const exitCode = redirects(client);

    await expect(client.stderr).toOutput('Replace all redirects');
    client.stdin.write(`${answer}\n`);
    if (answer === 'y') {
      await expect(client.stderr).toOutput('provide a name');
      client.stdin.write('n\n');
      await expect(client.stderr).toOutput('This is the only staged change');
      client.stdin.write('n\n');
    }

    expect(await exitCode).toBe(0);
    expect(uploads).toHaveLength(count);
  });

  it('rejects status before requesting approval to replace redirects', async () => {
    writeFileSync(
      jsonPath,
      JSON.stringify([{ ...fileRedirects[0], status: 302 }])
    );
    agent();

    expect(await run()).toBe(1);
    expect(uploads).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain(
      'Redirect 1: Use "statusCode"'
    );
    expect(client.stdout.getFullOutput()).not.toContain(
      'confirmation_required'
    );
  });

  it('checks the file before asking for approval', async () => {
    writeFileSync(jsonPath, '{ not json');
    agent();

    expect(await run()).toBe(1);
    expect(uploads).toEqual([]);
    expect(client.stderr.getFullOutput()).toContain('Invalid JSON file format');
    expect(client.stdout.getFullOutput()).not.toContain(
      'confirmation_required'
    );
  });

  it('needs no --confirm-name without --force', async () => {
    expect(await runArgs(jsonPath, '--yes')).toBe(0);
    expect(uploads).toEqual([
      expect.objectContaining({ redirects: fileRedirects, overwrite: false }),
    ]);
    expect(client.stderr.getFullOutput()).not.toContain('deprecated');
  });

  it('shows a hostile file name only as remote text', async () => {
    // Windows doesn't allow control characters in file names.
    const name =
      process.platform === 'win32' ? 'x&calc.json' : 'x\u001b[2J&calc.json';
    const hostile = join(jsonPath, '..', name);
    writeFileSync(hostile, JSON.stringify(fileRedirects));
    agent();

    expect(await runArgs(hostile, '--force')).toBe(2);
    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.data.effects[0]).not.toContain('\u001b');
    expect(result.next[0].command).toContain('--confirm-name redirects-test');
    expect(uploads).toEqual([]);
  });

  it('tracks the approval and redacts --confirm-name', async () => {
    client.stdin.isTTY = false;

    expect(await run('--confirm-name', 'redirects-test')).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:import', value: 'import' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'approval', value: 'destructive:approved' },
      { key: 'output:redirect-version-id', value: 'version-1' },
    ]);
  });
});

/**
 * JSON output with the temporary file path replaced by `<file>`. JSON escapes
 * the path, which doubles Windows backslashes, and on Windows the command
 * quotes it (a temp path can hold `~`), so the escaped quotes go too.
 */
function withFilePlaceholder(output: string, path: string): string {
  return output
    .split(JSON.stringify(path).slice(1, -1))
    .join('<file>')
    .split(path)
    .join('<file>')
    .split('\\"<file>\\"')
    .join('<file>');
}
