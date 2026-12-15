import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { listen } from 'async-listen';
import execa from 'execa';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';

// These tests run the built CLI, so they cover the entry point's routing of
// `vercel help search`, which the unit tests of the command do not reach.
const cliPath = resolve(__dirname, '../../../../dist/index.js');
const requests: string[] = [];
const server = createServer((req, res) => {
  requests.push(`${req.method} ${req.url}`);
  res.statusCode = 500;
  res.end('{}');
});
let apiUrl: string;
let cwd: string;

beforeAll(async () => {
  apiUrl = (await listen(server, { host: '127.0.0.1', port: 0 })).href;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => {
    server.close(error => (error ? reject(error) : resolve()));
  });
});

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'vercel-help-search-routing-'));
  requests.length = 0;
  await mkdir(join(cwd, 'config'));
});

afterEach(async () => {
  await rm(cwd, { recursive: true, force: true });
  // Help and `help search` are local: they make no API request.
  expect(requests).toEqual([]);
});

/** Runs the CLI with no token, an empty config directory, and no network use. */
function run(args: string[], env: NodeJS.ProcessEnv = {}) {
  return execa(
    process.execPath,
    [cliPath, '--global-config', join(cwd, 'config'), '--api', apiUrl, ...args],
    {
      cwd,
      reject: false,
      extendEnv: false,
      input: '',
      env: {
        PATH: process.env.PATH,
        PATHEXT: process.env.PATHEXT,
        SystemRoot: process.env.SystemRoot,
        HOME: process.env.HOME,
        USERPROFILE: process.env.USERPROFILE,
        TMPDIR: process.env.TMPDIR,
        TEMP: process.env.TEMP,
        NO_UPDATE_NOTIFIER: '1',
        VERCEL_TELEMETRY_DISABLED: '1',
        NO_COLOR: '1',
        FORCE_COLOR: '0',
        ...env,
      },
    }
  );
}

it('finds commands without a login', async () => {
  const result = await run(['help', 'search', 'add', 'a', 'domain']);
  expect(result.exitCode).toBe(0);
  const lines = result.stdout.split('\n');
  expect(lines[0]).toBe('Command\tSummary');
  expect(lines[1].split('\t')[0]).toBe('vercel domains add');
  expect(result.stderr).not.toContain('login');
});

it('finds an API endpoint from the list in the build, with no request', async () => {
  const [result, json] = await Promise.all([
    run(['help', 'search', 'create an access group']),
    run(['help', 'search', 'create an access group', '--json']),
  ]);
  expect(result.exitCode).toBe(0);
  const commands = result.stdout
    .split('\n')
    .slice(1)
    .map(line => line.split('\t')[0]);
  // No command creates an access group. The endpoint that does is the first
  // endpoint, after the commands.
  const firstEndpoint = commands.findIndex(command =>
    command.startsWith('vercel api /')
  );
  expect(firstEndpoint).toBeGreaterThan(0);
  expect(commands[firstEndpoint]).toMatch(
    /^vercel api \/v\d+\/access-groups --method POST --raw-field name=<NAME>$/
  );
  for (const command of commands.slice(firstEndpoint)) {
    expect(command).toMatch(/^vercel api "?\//);
  }

  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout).commands[firstEndpoint].path).toEqual([
    'api',
    expect.stringMatching(/^\/v\d+\/access-groups$/),
    '--method',
    'POST',
    '--raw-field',
    'name=<NAME>',
  ]);
});

it('reads one quoted argument the same way as several words', async () => {
  const [quoted, words] = await Promise.all([
    run(['help', 'search', 'add a domain']),
    run(['help', 'search', 'add', 'a', 'domain']),
  ]);
  expect(quoted.exitCode).toBe(0);
  expect(quoted.stdout).toBe(words.stdout);
});

it('writes one compact JSON document with --json', async () => {
  const cases = [
    ['help', 'search', 'add a domain', '--json'],
    ['help', '--json', 'search', 'add a domain'],
  ];
  const results = await Promise.all(cases.map(args => run(args)));
  for (const [index, args] of cases.entries()) {
    const result = results[index];
    expect(result.exitCode, args.join(' ')).toBe(0);
    expect(result.stdout.split('\n'), args.join(' ')).toHaveLength(1);
    expect(JSON.parse(result.stdout).commands[0]).toEqual({
      path: ['domains', 'add'],
      summary: expect.any(String),
    });
    expect(result.stderr, args.join(' ')).toBe('');
  }
});

it('prints the help page of the first result after the list with --with-help', async () => {
  const [list, page, result, json] = await Promise.all([
    run(['help', 'search', 'add a domain']),
    run(['domains', 'add', '--help']),
    run(['help', 'search', 'add a domain', '--with-help']),
    run(['help', 'search', 'add a domain', '--with-help', '--json']),
  ]);
  expect(result.exitCode).toBe(0);
  expect(list.stdout.split('\n')[1].split('\t')[0]).toBe('vercel domains add');
  // The list, an empty line, then the same page as `vercel domains add --help`.
  expect(result.stdout).toBe(`${list.stdout}\n\n${page.stdout}`);
  expect(result.stderr).toBe(list.stderr);

  expect(json.exitCode).toBe(0);
  expect(json.stdout.split('\n')).toHaveLength(1);
  const { commands } = JSON.parse(json.stdout);
  expect(commands[0].path).toEqual(['domains', 'add']);
  expect(commands[0].help.trimEnd()).toBe(page.stdout);
  expect(
    commands.slice(1).every((command: object) => !('help' in command))
  ).toBe(true);
  expect(json.stderr).toBe('');
});

it('prints the page that --help prints, for each kind of command', async () => {
  for (const [query, path] of [
    // A group.
    ['telemetry', ['telemetry']],
    // `vercel help --help` prints root help.
    ['help', ['help']],
    // Commands that print their own help. Without an argument, that help is
    // the page from their metadata.
    ['install', ['install']],
    ['integration add', ['integration', 'add']],
    ['connect create', ['connect', 'create']],
    // A beta command.
    ['billing budgets list', ['billing', 'budgets', 'list']],
  ] as const) {
    const [list, page, result] = await Promise.all([
      run(['help', 'search', query]),
      run([...path, '--help']),
      run(['help', 'search', query, '--with-help']),
    ]);
    expect(page.exitCode, query).toBe(0);
    expect(result.exitCode, query).toBe(0);
    expect(list.stdout.split('\n')[1].split('\t')[0], query).toBe(
      `vercel ${path.join(' ')}`
    );
    expect(result.stdout, query).toBe(`${list.stdout}\n\n${page.stdout}`);
  }
});

it('points to the help of `vercel sandbox`, which another program prints', async () => {
  const [list, result, json] = await Promise.all([
    run(['help', 'search', 'sandbox']),
    run(['help', 'search', 'sandbox', '--with-help']),
    run(['help', 'search', 'sandbox', '--with-help', '--json']),
  ]);
  expect(result.exitCode).toBe(0);
  expect(list.stdout.split('\n')[1].split('\t')[0]).toBe('vercel sandbox');
  expect(result.stdout).toBe(list.stdout);
  // The help command keeps the global options of the run.
  expect(result.stderr).toContain(
    '  Read the help of the first command:\n    vercel sandbox --help --global-config '
  );

  expect(json.exitCode).toBe(0);
  const document = JSON.parse(json.stdout);
  expect(document.commands[0]).toEqual({
    path: ['sandbox'],
    summary: expect.any(String),
    help: null,
  });
  expect(document.next).toHaveLength(1);
  expect(document.next[0].argv.slice(0, 3)).toEqual([
    'vercel',
    'sandbox',
    '--help',
  ]);
  expect(json.stderr).toBe('');
});

it('prints no help page with --with-help when no command matches', async () => {
  const [result, json] = await Promise.all([
    run(['help', 'search', 'xyzzy', '--with-help']),
    run(['help', 'search', 'xyzzy', '--with-help', '--json']),
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe('Command\tSummary');
  expect(JSON.parse(json.stdout)).toEqual({ commands: [] });
});

it('warns that --with-help=false turns the option on', async () => {
  const [on, result, json] = await Promise.all([
    run(['help', 'search', 'add a domain', '--with-help']),
    run(['help', 'search', 'add a domain', '--with-help=false']),
    run(['help', 'search', 'add a domain', '--with-help=false', '--json']),
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe(on.stdout);
  expect(result.stderr).toContain(
    '--with-help=false turns --with-help on. Use --no-with-help to turn it off.'
  );

  // JSON output has no warning. The result shows that the option is on.
  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout).commands[0].help).toEqual(expect.any(String));
  expect(json.stderr).toBe('');
});

it('exits 0 with only the table header when no command matches', async () => {
  const result = await run(['help', 'search', 'xyzzy']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe('Command\tSummary');
  expect(result.stderr).toContain('No commands match "xyzzy".');
});

it('exits 2 without a query', async () => {
  const [result, json] = await Promise.all([
    run(['help', 'search']),
    run(['help', 'search', '--json']),
  ]);
  expect(result.exitCode).toBe(2);
  expect(result.stdout).toBe('');
  expect(result.stderr).toContain("Can't search commands without a query.");

  expect(json.exitCode).toBe(2);
  expect(json.stdout).toBe('');
  const lines = json.stderr.trim().split('\n');
  expect(JSON.parse(lines[lines.length - 1])).toMatchObject({
    status: 'error',
    reason: 'missing_arguments',
  });
});

it('shows the help of `help search` for --help and -h', async () => {
  const [longHelp, shortHelp, before, after, helpPath, unknown] =
    await Promise.all([
      run(['help', 'search', '--help']),
      run(['help', 'search', '-h']),
      run(['help', '-h', 'search', 'add a domain']),
      run(['help', 'search', '-h']),
      run(['help', 'help', 'search']),
      run(['help', 'help', 'nope']),
    ]);
  for (const [flag, result] of [
    ['--help', longHelp],
    ['-h', shortHelp],
  ] as const) {
    expect(result.exitCode, flag).toBe(0);
    expect(result.stdout, flag).toContain('vercel help search <query>...');
    expect(result.stdout, flag).toContain('Find commands by task');
    expect(result.stdout, flag).toContain('--json');
    expect(result.stdout, flag).not.toContain('Command\tSummary');
  }
  expect(before.exitCode).toBe(0);
  expect(before.stdout).toBe(after.stdout);

  // `vercel help <path>` shows the same page as `vercel <path> --help`.
  expect(helpPath.exitCode).toBe(0);
  expect(helpPath.stdout).toBe(after.stdout);
  expect(after.stdout).toMatch(
    /Arguments:\n {2}<query>\.\.\. +The task in plain words/
  );

  expect(unknown.exitCode).toBe(2);
  expect(unknown.stdout).toBe('');
});

it('gives a detected agent human output, and JSON only with --json', async () => {
  const env = { AI_AGENT: 'routing-test-agent' };
  const [human, person, withHelp, json, missing] = await Promise.all([
    run(['help', 'search', 'add a domain'], env),
    run(['help', 'search', 'add a domain', '--with-help']),
    run(['help', 'search', 'add a domain', '--with-help'], env),
    run(['help', 'search', 'add a domain', '--json'], env),
    run(['help', 'search'], env),
  ]);
  expect(human.exitCode).toBe(0);
  expect(human.stdout.split('\n')[0]).toBe('Command\tSummary');

  expect(withHelp.exitCode).toBe(0);
  expect(withHelp.stdout).toBe(person.stdout);

  expect(json.exitCode).toBe(0);
  expect(JSON.parse(json.stdout).commands[0].path).toEqual(['domains', 'add']);

  expect(missing.exitCode).toBe(2);
  expect(missing.stdout).toBe('');
});

it('behaves the same in CI and with --non-interactive', async () => {
  for (const options of [[], ['--with-help']]) {
    const search = ['help', 'search', 'add a domain', ...options];
    const variants = [
      [search, { CI: '1' }],
      [[...search, '--non-interactive'], {}],
      [['--non-interactive', ...search], {}],
    ] as const;
    const [plain, ...results] = await Promise.all([
      run(search),
      ...variants.map(([args, env]) => run([...args], env)),
    ]);
    for (const [index, [args]] of variants.entries()) {
      const result = results[index];
      expect(result.exitCode, args.join(' ')).toBe(0);
      expect(result.stdout, args.join(' ')).toBe(plain.stdout);
    }
  }
});

it('takes global options before and after the command', async () => {
  const variants = [
    ['--cwd', cwd, 'help', 'search', 'add a domain'],
    ['help', 'search', 'add a domain', '--cwd', cwd],
    ['help', '--debug', 'search', 'add a domain'],
    ['help', '--', 'search', 'add a domain'],
  ];
  const [plain, ...results] = await Promise.all([
    run(['help', 'search', 'add a domain']),
    ...variants.map(args => run(args)),
  ]);
  for (const [index, args] of variants.entries()) {
    const result = results[index];
    expect(result.exitCode, args.join(' ')).toBe(0);
    expect(result.stdout, args.join(' ')).toBe(plain.stdout);
  }
});

it('does not print the query in --debug output', async () => {
  const result = await run([
    'help',
    'search',
    'zzqsecretword domain',
    '--debug',
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stderr).not.toContain('zzqsecretword');
});

it('prints only the version for --version', async () => {
  const [version, result] = await Promise.all([
    run(['--version']),
    run(['help', 'search', 'add a domain', '--version']),
  ]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toBe(version.stdout);
  expect(result.stdout).toMatch(/^\d+\.\d+\.\d+/);
});

it('names an unknown option, wherever it is', async () => {
  const cases = [
    ['help', 'search', 'domain', '--nope'],
    ['help', '--nope', 'search', 'domain'],
  ];
  const results = await Promise.all(cases.map(args => run(args)));
  for (const [index, args] of cases.entries()) {
    const result = results[index];
    expect(result.exitCode, args.join(' ')).toBe(2);
    expect(result.stdout, args.join(' ')).toBe('');
    expect(result.stderr, args.join(' ')).toContain('--nope');
    expect(result.stderr, args.join(' ')).toContain(
      'vercel help search --help'
    );
  }
});

it('searches when the directory has an entry named search', async () => {
  await mkdir(join(cwd, 'search'));
  await writeFile(join(cwd, 'search', 'index.html'), '<p>site</p>');
  const result = await run(['help', 'search', 'add a domain']);
  expect(result.exitCode).toBe(0);
  expect(result.stdout.split('\n')[1].split('\t')[0]).toBe(
    'vercel domains add'
  );
});

it('keeps the other forms of `vercel help`', async () => {
  const [
    root,
    help,
    helpHelp,
    deploy,
    helpDeploy,
    envAdd,
    helpEnvAdd,
    unknown,
  ] = await Promise.all([
    run(['--help']),
    run(['help']),
    run(['help', 'help']),
    run(['deploy', '--help']),
    run(['help', 'deploy']),
    run(['env', 'add', '--help']),
    run(['help', 'env', 'add']),
    run(['help', 'env', 'nope']),
  ]);
  expect(root.exitCode).toBe(0);
  for (const [args, result] of [
    [['help'], help],
    [['help', 'help'], helpHelp],
  ] as const) {
    expect(result.exitCode, args.join(' ')).toBe(0);
    expect(result.stdout, args.join(' ')).toBe(root.stdout);
  }
  expect(root.stdout).toMatch(
    /help +Show help for a command, or find a command by task/
  );
  expect(root.stdout).toContain(
    '    vercel help search "add a domain" --with-help'
  );

  expect(helpDeploy.exitCode).toBe(0);
  expect(helpDeploy.stdout).toBe(deploy.stdout);

  expect(helpEnvAdd.exitCode).toBe(0);
  expect(helpEnvAdd.stdout).toBe(envAdd.stdout);

  expect(unknown.exitCode).toBe(2);
  expect(unknown.stdout).toBe('');
});
