import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execCli } from '../helpers/exec';
import { getCliPath } from '../helpers/get-cli-path';

// The entry point prints the version banner before the command runs, so these
// run the built CLI against a local API.

const binaryPath = getCliPath();
const { version } = JSON.parse(
  readFileSync(new URL('../../package.json', import.meta.url), 'utf8')
);
// Help and error text can name the CLI, but not at the start of a line.
const bannerLine = /^Vercel CLI /m;
const banner = new RegExp(`^Vercel CLI ${version.replaceAll('.', '\\.')}`, 'm');

let server: Server;
let api: string;
let root: string;
let homeDir: string;
let configDir: string;
let workDir: string;

beforeAll(async () => {
  const routes: Record<string, object> = {
    '/v2/user': {
      user: {
        id: 'user_1',
        username: 'me',
        email: 'me@example.com',
        mfa: { enabled: true },
      },
    },
    '/v2/teams': { teams: [], pagination: { count: 0, next: null } },
    '/teams/team_test': { id: 'team_test', slug: 'test' },
    '/v1/observability/events': {
      queryId: 'q_1',
      events: [],
      pagination: { hasMore: false, nextCursor: null },
      meta: {},
    },
  };
  server = createServer((req, res) => {
    const found = routes[req.url?.split('?')[0] ?? ''];
    res.writeHead(found ? 200 : 404, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify(
        found ?? { error: { code: 'not_found', message: 'Not found' } }
      )
    );
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise(resolve => server.close(resolve));
});

// An agent with no credentials starts a device login. Each run has a token,
// and it can open no browser and reach no host other than this machine.
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'vc-version-banner-'));
  homeDir = join(root, 'home');
  // The default global config directory for XDG_DATA_HOME below.
  configDir = join(homeDir, 'data', 'com.vercel.cli');
  workDir = join(root, 'work');
  await mkdir(configDir, { recursive: true });
  await mkdir(workDir);
  await mkdir(join(root, 'bin'));
  await writeFile(
    join(configDir, 'config.json'),
    JSON.stringify({ credStorage: 'file', telemetry: { enabled: false } })
  );
  await writeFile(
    join(configDir, 'auth.json'),
    JSON.stringify({ token: 'fake_token' })
  );
  for (const name of ['open', 'xdg-open']) {
    await writeFile(join(root, 'bin', name), '#!/bin/sh\nexit 0\n', {
      mode: 0o755,
    });
  }
  await writeFile(
    join(root, 'loopback-only.cjs'),
    `const net = require('node:net');
const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function (...args) {
  let options = Array.isArray(args[0]) ? args[0][0] : args[0];
  if (options === null || typeof options !== 'object') {
    options = { port: args[0], host: args[1] };
  }
  const host = options.host ?? 'localhost';
  if (
    options.path === undefined &&
    !['127.0.0.1', '::1', 'localhost'].includes(host)
  ) {
    throw new Error('Refused a connection to ' + host);
  }
  return connect.apply(this, args);
};
`
  );
  return () => rm(root, { recursive: true, force: true });
});

// Only OS process essentials survive, so each run sets the agent markers and
// the terminal state itself. The shell that runs the tests can be an agent.
const osEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|comspec|pathext|tmpdir|tmp|temp)$/i.test(key)
  )
);
const pathKey = Object.keys(osEnv).find(key => /^path$/i.test(key)) ?? 'PATH';
// stdin is not a terminal in each run. FORCE_TTY makes the CLI read it as one.
const terminal = { FORCE_TTY: '1' };
const noTerminal = { FORCE_TTY: '0' };
const agent = { AI_AGENT: 'test-agent' };

function run(args: string[], runEnv: Record<string, string>) {
  return execCli(
    binaryPath,
    [
      ...args,
      '--global-config',
      configDir,
      '--cwd',
      workDir,
      '--api',
      api,
      '--token',
      'fake_token',
    ],
    {
      cwd: workDir,
      token: false,
      scope: false,
      timeout: 30_000,
      extendEnv: false,
      stdin: 'ignore',
      env: {
        ...osEnv,
        [pathKey]: `${join(root, 'bin')}${delimiter}${osEnv[pathKey] ?? ''}`,
        HOME: homeDir,
        USERPROFILE: homeDir,
        XDG_DATA_HOME: join(homeDir, 'data'),
        XDG_CACHE_HOME: join(homeDir, 'cache'),
        NODE_OPTIONS: `--require ${JSON.stringify(join(root, 'loopback-only.cjs'))}`,
        VERCEL_TELEMETRY_DISABLED: '1',
        ...runEnv,
      },
    }
  );
}

describe('version banner', () => {
  it.each([
    ['a person with no terminal', ['whoami'], noTerminal],
    ['a person at a terminal', ['whoami'], terminal],
    ['CI', ['whoami'], { ...noTerminal, CI: '1' }],
    ['an agent marker at a terminal', ['whoami'], { ...agent, ...terminal }],
    [
      'an agent with --non-interactive=false',
      ['whoami', '--non-interactive=false'],
      { ...agent, ...noTerminal },
    ],
    [
      'an agent with --no-non-interactive',
      ['whoami', '--no-non-interactive'],
      { ...agent, ...noTerminal },
    ],
    [
      'the option given two times, the second one false',
      ['whoami', '--non-interactive', '--non-interactive=false'],
      noTerminal,
    ],
    ['help in an interactive run', ['deploy', '--help'], noTerminal],
    ['root help in an interactive run', ['--help'], noTerminal],
    [
      'root help for an agent marker at a terminal',
      ['--help'],
      { ...agent, ...terminal },
    ],
    ['build help in an interactive run', ['build', '--help'], noTerminal],
  ])('is on stderr for %s', async (_name, args, runEnv) => {
    const result = await run(args, runEnv);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(banner);
    expect(result.stdout).not.toMatch(bannerLine);
  });

  it.each([
    ['an agent with no terminal', ['whoami'], { ...agent, ...noTerminal }],
    [
      'an agent with no terminal in CI',
      ['whoami'],
      { ...agent, ...noTerminal, CI: '1' },
    ],
    ['--non-interactive', ['whoami', '--non-interactive'], noTerminal],
    [
      '--non-interactive at a terminal',
      ['whoami', '--non-interactive'],
      terminal,
    ],
    [
      '--non-interactive in CI',
      ['whoami', '--non-interactive'],
      { ...noTerminal, CI: '1' },
    ],
    ['--non-interactive=1', ['whoami', '--non-interactive=1'], noTerminal],
    ['--non-interactive=0', ['whoami', '--non-interactive=0'], noTerminal],
    [
      'the option given two times',
      ['whoami', '--non-interactive', '--non-interactive'],
      noTerminal,
    ],
    [
      'help for an agent with no terminal',
      ['deploy', '--help'],
      { ...agent, ...noTerminal },
    ],
    [
      'root help for an agent with no terminal',
      ['--help'],
      { ...agent, ...noTerminal },
    ],
    [
      'help with --non-interactive',
      ['deploy', '--help', '--non-interactive'],
      noTerminal,
    ],
    [
      'build help for an agent with no terminal',
      ['build', '--help'],
      { ...agent, ...noTerminal },
    ],
    ['--json', ['whoami', '--json'], noTerminal],
    ['--json at a terminal', ['whoami', '--json'], terminal],
  ])('is absent for %s', async (_name, args, runEnv) => {
    const result = await run(args, runEnv);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).not.toMatch(bannerLine);
    expect(result.stdout).not.toMatch(bannerLine);
  });

  // The line is the answer of `vercel --version`, so each mode gets it.
  it.each([
    ['a person', ['--version'], noTerminal],
    ['an agent with no terminal', ['--version'], { ...agent, ...noTerminal }],
    ['an agent with no terminal', ['-v'], { ...agent, ...noTerminal }],
    ['--non-interactive', ['--version', '--non-interactive'], noTerminal],
  ])('is on stderr for `vercel --version` for %s (%j)', async (_name, args, runEnv) => {
    const result = await run(args, runEnv);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toMatch(banner);
    expect(result.stdout).toBe(version);
  });

  it('is absent for `vercel --version --json`', async () => {
    const result = await run(['--version', '--json'], {
      ...agent,
      ...noTerminal,
    });

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).not.toMatch(bannerLine);
    expect(JSON.parse(result.stdout)).toEqual({ version });
  });

  // `--version` after a command name follows the mode of the run.
  it('follows the mode for `vercel deploy --version`', async () => {
    const interactive = await run(['deploy', '--version'], noTerminal);
    const nonInteractive = await run(['deploy', '--version'], {
      ...agent,
      ...noTerminal,
    });

    expect(interactive.stderr).toMatch(banner);
    expect(interactive.stdout).toBe(version);
    expect(nonInteractive.stderr).not.toMatch(bannerLine);
    expect(nonInteractive.stdout).toBe(version);
  });

  it('changes no other output of the command', async () => {
    const interactive = await run(['whoami'], noTerminal);
    const nonInteractive = await run(
      ['whoami', '--non-interactive'],
      noTerminal
    );

    expect(interactive.stderr).toMatch(banner);
    expect(nonInteractive.stderr).toBe(
      interactive.stderr
        .split('\n')
        .filter(line => !bannerLine.test(line))
        .join('\n')
    );
    expect(nonInteractive.stdout).toBe(interactive.stdout);
    expect(nonInteractive.stdout).toBe('me');
    expect(nonInteractive.exitCode).toBe(interactive.exitCode);
  });

  it('keeps the error and the exit code of a failed command', async () => {
    const interactive = await run(['whoami', '--not-an-option'], noTerminal);
    const nonInteractive = await run(['whoami', '--not-an-option'], {
      ...agent,
      ...noTerminal,
    });

    expect(interactive.exitCode).toBe(2);
    expect(interactive.stderr).toMatch(banner);
    expect(interactive.stderr).toContain('--not-an-option');
    expect(nonInteractive.exitCode).toBe(2);
    expect(`${nonInteractive.stdout}${nonInteractive.stderr}`).toContain(
      '--not-an-option'
    );
    expect(nonInteractive.stderr).not.toMatch(bannerLine);
    expect(nonInteractive.stdout).not.toMatch(bannerLine);
  });

  // The beta notice is a part of the banner line.
  it('hides the beta notice with the banner', async () => {
    const interactive = await run(['crons', '--help'], noTerminal);
    const nonInteractive = await run(['crons', '--help'], {
      ...agent,
      ...noTerminal,
    });

    expect(interactive.stderr).toMatch(banner);
    expect(interactive.stderr).toContain('| crons is in beta');
    expect(nonInteractive.stderr).not.toMatch(bannerLine);
    expect(nonInteractive.stderr).not.toContain('is in beta');
    expect(nonInteractive.stdout).toBe(interactive.stdout);
  });
});

// The entry point also decides the other stderr lines of a `--json` run.
describe('stderr of a `--json` run', () => {
  const claudeCode = { CLAUDECODE: '1' };

  it('has no spinner text', async () => {
    const result = await run(['teams', 'ls', '--json'], noTerminal);

    expect(result.exitCode, result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout).teams).toBeInstanceOf(Array);
  });

  it('has no Claude Code hint line, which a run with no `--json` keeps', async () => {
    const json = await run(['whoami', '--json'], {
      ...claudeCode,
      ...noTerminal,
    });
    const human = await run(['whoami'], { ...claudeCode, ...noTerminal });

    expect(json.exitCode, json.stderr).toBe(0);
    expect(json.stderr).toBe('');
    expect(human.stderr).toContain('<claude-code-hint ');
  });
});

describe('agent onboarding at the CLI entry point', () => {
  const offer = 'https://vercel.com/get-started.md';
  const event = 'output:agent_onboarding';
  const env = { ...agent, ...noTerminal, VERCEL_TELEMETRY_DEBUG: '1' };
  const status = ['version', 'autoupdate', 'status'];

  it.each([
    ['logs'],
    ['traces', 'search'],
  ])('keeps implicit JSON Lines intact for %s and defers the offer', async (...args) => {
    await rm(join(configDir, 'config.json'));
    const result = await run(args, {
      ...agent,
      ...noTerminal,
      VERCEL_ORG_ID: 'team_test',
      VERCEL_PROJECT_ID: 'prj_test',
    });
    expect(result.exitCode, result.stdout + result.stderr).toBe(0);
    expect(result.stderr).toBe('');
    expect(JSON.parse(result.stdout)).toMatchObject({
      type: 'summary',
      recordsReturned: 0,
    });
    const first = await run(status, env);
    expect(first.stderr).toContain(offer);
  });

  it('defers onboarding during version and account checks on a fresh profile', async () => {
    await rm(join(configDir, 'config.json'));
    for (const args of [['version'], ['whoami']]) {
      const probe = await run(args, env);
      expect(probe.exitCode, probe.stderr).toBe(0);
      expect(probe.stderr).not.toContain(offer);
      expect(probe.stderr).not.toContain(event);
    }

    const first = await run(status, env);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stdout).not.toContain(offer);
    expect(first.stderr).toContain(offer);
    expect(first.stderr.split(event)).toHaveLength(2);

    const repeat = await run(status, env);
    expect(repeat.exitCode, repeat.stderr).toBe(0);
    expect(repeat.stderr).not.toContain(offer);
    expect(repeat.stderr).not.toContain(event);
  });

  it('keeps the offer after a command error in a linked project with a token', async () => {
    await rm(join(configDir, 'config.json'));
    await mkdir(join(workDir, '.vercel'));
    await writeFile(
      join(workDir, '.vercel', 'project.json'),
      JSON.stringify({
        projectId: 'prj_test',
        orgId: 'team_test',
        projectName: 'test',
      })
    );
    const failed = await run(['version', 'autoupdate', 'invalid'], env);
    expect(failed.exitCode, failed.stderr).toBe(2);
    expect(failed.stderr).not.toContain(offer);
    expect(failed.stderr).not.toContain(event);
    const first = await run(status, env);
    expect(first.exitCode, first.stderr).toBe(0);
    expect(first.stderr).toContain(offer);
  });
});
