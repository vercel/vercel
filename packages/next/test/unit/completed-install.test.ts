import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { installCommandAlreadyRan } from '../../src/completed-install';

const cwd = join(process.cwd(), 'apps', 'web');
const command = 'pnpm install --frozen-lockfile';
const ENV_KEYS = [
  'VERCEL_INSTALL_COMPLETED',
  'VERCEL_INSTALL_COMPLETED_COMMAND',
  'VERCEL_INSTALL_COMPLETED_COMMAND_CWD',
];

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

it.each([
  ['the same command in the same directory', ['1', command, cwd], true],
  [
    'other whitespace and a trailing slash',
    ['1', `  ${command}\n`, `${cwd}/`],
    true,
  ],
  ['only the default install ran', ['1'], false],
  ['a longer command', ['1', `${command} --prod`, cwd], false],
  ['a different directory', ['1', command, join(cwd, '..')], false],
  ['no recorded directory', ['1', command], false],
  ['no marker', [undefined, command, cwd], false],
])('installCommandAlreadyRan: %s', (_name, values, expected) => {
  ENV_KEYS.forEach((key, index) => {
    const value = values[index];
    if (value !== undefined) process.env[key] = value;
  });
  expect(installCommandAlreadyRan(command, cwd)).toBe(expected);
});
