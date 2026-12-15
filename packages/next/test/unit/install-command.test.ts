import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { build } from '../../src';

const installCommand = 'node install.js';
const ENV_KEYS = [
  'VERCEL_INSTALL_COMPLETED',
  'VERCEL_INSTALL_COMPLETED_COMMAND',
  'VERCEL_INSTALL_COMPLETED_COMMAND_CWD',
  'NPM_AUTH_TOKEN',
];
let cwd: string;

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), 'next-install-command-'));
  await writeFile(
    join(cwd, 'install.js'),
    `require('fs').appendFileSync('installs.log', 'x');`
  );
});

afterEach(async () => {
  for (const key of ENV_KEYS) delete process.env[key];
  await rm(cwd, { recursive: true, force: true });
});

it.each([
  ['skips the command that already ran in the same directory', {}, ''],
  ['runs the command when no install ran', { completed: '' }, 'x'],
  ['runs the command when a different command ran', { ran: 'npm ci' }, 'x'],
  ['runs the command when `NPM_AUTH_TOKEN` is set', { token: 'token' }, 'x'],
  ['runs the command in legacy mode', { next: '7.0.2' }, 'x'],
])('%s', async (_name, options, installs) => {
  const {
    completed = '1',
    ran = installCommand,
    token,
    next,
  } = options as {
    completed?: string;
    ran?: string;
    token?: string;
    next?: string;
  };
  await writeFile(
    join(cwd, 'package.json'),
    JSON.stringify({ private: true, dependencies: next ? { next } : {} })
  );
  process.env.VERCEL_INSTALL_COMPLETED = completed;
  process.env.VERCEL_INSTALL_COMPLETED_COMMAND = ran;
  process.env.VERCEL_INSTALL_COMPLETED_COMMAND_CWD = cwd;
  if (token) process.env.NPM_AUTH_TOKEN = token;

  // The build command fails, so the build stops after the install step.
  await expect(
    build({
      files: {},
      entrypoint: 'package.json',
      workPath: cwd,
      repoRootPath: cwd,
      config: {
        installCommand: ` ${installCommand} `,
        buildCommand: 'node missing-build.js',
      },
      meta: { skipDownload: true },
    })
  ).rejects.toThrow('Command "node missing-build.js" exited with 1');
  const log = await readFile(join(cwd, 'installs.log'), 'utf8').catch(() => '');
  expect(log).toBe(installs);
});
