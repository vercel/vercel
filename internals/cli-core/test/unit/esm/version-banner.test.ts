import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);

// Only OS process essentials survive, so each test sets the agent markers
// and the terminal state itself. The shell that runs the tests can be an
// agent.
const osEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|comspec|pathext|tmpdir|tmp|temp)$/i.test(key)
  )
);
const agent = { AI_AGENT: 'test-agent' };
// The child gets a pipe on stdin. FORCE_TTY makes the CLI read it as a terminal.
const terminal = { FORCE_TTY: '1' };

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map(directory => rm(directory, { recursive: true, force: true }))
  );
});

// A directory with `src/vc.js` and only the modules that its fast paths
// import. No other part of the CLI is there, so a run cannot log in or send a
// request.
async function fixture({
  buildLabel,
  detection = true,
}: {
  buildLabel?: string;
  detection?: boolean;
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'vc-version-banner-'));
  directories.push(dir);
  await copyFile('src/vc.js', join(dir, 'vc.js'));
  await writeFile(join(dir, 'package.json'), '{ "type": "module" }\n');
  await writeFile(
    join(dir, 'version.mjs'),
    `export const version = "1.2.3";\n${
      buildLabel
        ? `export const buildLabel = ${JSON.stringify(buildLabel)};\n`
        : ''
    }`
  );
  await writeFile(
    join(dir, 'help.js'),
    'export const help = () => "root help\\n";\n'
  );
  await writeFile(
    join(dir, 'root-help-commands.mjs'),
    'export const rootHelpCommands = [];\n'
  );
  if (detection) {
    const packageDir = join(dir, 'node_modules', '@vercel', 'detect-agent');
    await mkdir(packageDir, { recursive: true });
    await copyFile(
      require.resolve('@vercel/detect-agent'),
      join(packageDir, 'index.js')
    );
    await writeFile(
      join(packageDir, 'package.json'),
      '{ "name": "@vercel/detect-agent", "main": "index.js" }\n'
    );
  }
  return dir;
}

// Inside the native binary, pkg.js marks the process as native before it
// re-enters vc.js with VERCEL_VC_NATIVE=1. A process that only inherited that
// variable has no marker.
async function nativeMarker(dir: string): Promise<string> {
  const marker = join(dir, 'pkg-marker.cjs');
  await writeFile(
    marker,
    "globalThis[Symbol.for('vercel.cli.launch')] = { runtime: 'native' };\n"
  );
  return marker;
}

function run(
  dir: string,
  option: string,
  env: Record<string, string> = {},
  nodeOptions: string[] = []
) {
  return execFileAsync(
    process.execPath,
    [...nodeOptions, join(dir, 'vc.js'), option],
    { env: { ...osEnv, ...env } }
  );
}

describe('vc.js version banner', () => {
  it('labels native binary installs on stderr while preserving stdout semver', async () => {
    const dir = await fixture();

    const { stdout, stderr } = await run(
      dir,
      '--version',
      { VERCEL_VC_NATIVE: '1' },
      ['--require', await nativeMarker(dir)]
    );

    expect(stdout.trim()).toBe('1.2.3');
    expect(stderr.trim()).toBe('Vercel CLI 1.2.3 (native)');
  });

  it('includes the CI build label when version.mjs exports one', async () => {
    const dir = await fixture({ buildLabel: 'pr-115 abc1234' });

    const { stdout, stderr } = await run(
      dir,
      '--version',
      { VERCEL_VC_NATIVE: '1' },
      ['--require', await nativeMarker(dir)]
    );

    expect(stdout.trim()).toBe('1.2.3');
    expect(stderr.trim()).toBe('Vercel CLI 1.2.3 (native, pr-115 abc1234)');
  });

  // The line is the answer of `vercel --version`, so each mode gets it.
  it.each([
    ['a person with no terminal', '--version', {}],
    ['a person at a terminal', '--version', terminal],
    ['an agent with no terminal', '--version', agent],
    ['an agent with no terminal', '-v', agent],
    ['an agent marker at a terminal', '--version', { ...agent, ...terminal }],
  ])('prints the version line for %s with %s', async (_name, option, env) => {
    const { stdout, stderr } = await run(await fixture(), option, env);

    expect(stdout).toBe('1.2.3\n');
    expect(stderr).toBe('Vercel CLI 1.2.3\n');
  });

  it('prints the version line when the agent detection is missing', async () => {
    const dir = await fixture({ detection: false });

    const { stdout, stderr } = await run(dir, '--version', agent);

    expect(stdout).toBe('1.2.3\n');
    expect(stderr).toBe('Vercel CLI 1.2.3\n');
  });

  it.each([
    ['a person with no terminal', '--help', {}],
    ['a person at a terminal', '--help', terminal],
    ['an agent marker at a terminal', '--help', { ...agent, ...terminal }],
    ['an agent marker at a terminal', '-h', { ...agent, ...terminal }],
  ])('prints the banner above root help for %s with %s', async (_name, option, env) => {
    const { stdout, stderr } = await run(await fixture(), option, env);

    expect(stdout).toBe('root help\n');
    expect(stderr).toBe('Vercel CLI 1.2.3\n');
  });

  it.each([
    ['--help', agent],
    ['-h', agent],
    ['--help', { CLAUDECODE: '1' }],
  ])('prints root help with no banner for an agent with no terminal (%s, %j)', async (option, env) => {
    const { stdout, stderr } = await run(await fixture(), option, env);

    expect(stdout).toBe('root help\n');
    expect(stderr).toBe('');
  });

  it('prints root help when the agent detection is missing', async () => {
    const dir = await fixture({ detection: false });

    const { stdout, stderr } = await run(dir, '--help', agent);

    expect(stdout).toBe('root help\n');
    expect(stderr).toBe('Vercel CLI 1.2.3\n');
  });
});
