import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import execa from 'execa';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { toNativeChildCommand } from '../../../src/util/native-child-command';

const NODE = '/opt/node/bin/node';
const native = { isNative: true, resolveNode: () => NODE };

/** The text of each argument, as the child gets it. */
const asText = (command: readonly unknown[]) => command.map(String);

// Commands that the packager's wrapper changes: it puts the CLI binary in
// place of `node`.
const REPLACED_BY_WRAPPER = [
  ['node', '--version'],
  ['node', 'ws-test.mjs', 'https://example.vercel.app'],
  ['node', '/tmp/project/wsclient.js'],
  ['sh', '-c', 'node --version'],
  ['sh', '-c', 'node /tmp/project/wsclient.js'],
  ['sh', '-c', 'node --test test/host.test.mjs'],
  ['bash', '-c', 'node -e "console.log(1+1)"'],
  ['zsh', '-c', 'node'],
  ['pwsh', '-c', 'node server.js'],
  ['cmd', '/c', 'node server.js'],
  ['cmd', '/c', 'node', 'server.js'],
  ['sh', '-c', '"node" a.js'],
  ['sh', '-c', '"node a.js"'],
  ['docker', 'exec', 'app', 'sh', '-c', 'node a.js'],
  // The wrapper does this for programs that are not a shell too.
  ['grep', '-c', 'node', 'package.json'],
  ['kubectl', 'logs', 'web-0', '-c', 'node'],
  ['python3', '-c', 'node = 1; print(node)'],
  ['nix', 'develop', '-c', 'node', 'app.js'],
  ['echo', '-c', 'node'],
];

// Commands that the wrapper does not change.
const KEPT_BY_WRAPPER = [
  ['echo', 'hello'],
  ['env', 'node', 'a.js'],
  ['/usr/local/bin/node', 'a.js'],
  ['npx', 'node', 'a.js'],
  ['node.exe', 'a.js'],
  ['sh', '-c', 'true; node a.js'],
  ['sh', '-c', 'exec node a.js'],
  ['sh', '-c', 'nodemon a.js'],
  ['sh', '-c', 'node-gyp rebuild'],
  ['sh', '-c', ' node a.js'],
  ['sh', '-lc', 'node a.js'],
  ['python3', '-c', 'print(1)'],
  ['grep', '-c', 'nodes', 'package.json'],
  ['cmd', '/C', 'node a.js'],
  ['-c', 'node a.js'],
  ['sh', 'node a.js'],
];

describe('toNativeChildCommand', () => {
  it('does not change a command outside the native binary', () => {
    const resolveNode = vi.fn(() => NODE);
    for (const command of [...REPLACED_BY_WRAPPER, ...KEPT_BY_WRAPPER]) {
      // Strict: each argument is the same string, not a String object.
      expect(
        toNativeChildCommand(command, { isNative: false, resolveNode })
      ).toStrictEqual(command);
    }
    expect(resolveNode).not.toHaveBeenCalled();
  });

  it('reads the in-process launch marker, not VERCEL_VC_NATIVE', () => {
    const launchKey = Symbol.for('vercel.cli.launch');
    const globals = globalThis as Record<symbol, unknown>;
    const previous = globals[launchKey];
    const resolveNode = () => NODE;
    vi.stubEnv('VERCEL_VC_NATIVE', '1');
    try {
      // A JS CLI that the native binary started inherits the variable.
      globals[launchKey] = {
        runtime: 'cli-support',
        reason: 'inherited_native_env',
      };
      expect(
        toNativeChildCommand(['node', 'a.js'], { resolveNode })
      ).toStrictEqual(['node', 'a.js']);

      globals[launchKey] = { runtime: 'native' };
      expect(
        toNativeChildCommand(['node', 'a.js'], { resolveNode })
      ).toStrictEqual([NODE, 'a.js']);
    } finally {
      if (previous === undefined) {
        delete globals[launchKey];
      } else {
        globals[launchKey] = previous;
      }
      vi.unstubAllEnvs();
    }
  });

  it('replaces only a bare `node` in the first position', () => {
    expect(toNativeChildCommand(['node', '--version'], native)).toStrictEqual([
      NODE,
      '--version',
    ]);
    expect(toNativeChildCommand(['node'], native)).toStrictEqual([NODE]);
    expect(toNativeChildCommand(['env', 'node', 'a.js'], native)).toStrictEqual(
      ['env', 'node', 'a.js']
    );
    expect(toNativeChildCommand([], native)).toStrictEqual([]);
  });

  it('lets a missing Node.js fail the command', () => {
    const resolveNode = () => {
      throw new Error('Could not find the Node.js executable in PATH.');
    };
    expect(() =>
      toNativeChildCommand(['node', 'a.js'], { isNative: true, resolveNode })
    ).toThrow('Could not find the Node.js executable in PATH.');
    // Only a bare `node` needs the lookup.
    expect(
      asText(
        toNativeChildCommand(['sh', '-c', 'node a.js'], {
          isNative: true,
          resolveNode,
        })
      )
    ).toEqual(['sh', '-c', 'node a.js']);
  });

  it.each(
    [...REPLACED_BY_WRAPPER, ...KEPT_BY_WRAPPER].map(command => [command])
  )('keeps the text of each argument of %j', command => {
    const expected =
      command[0] === 'node' ? [NODE, ...command.slice(1)] : command;
    expect(asText(toNativeChildCommand(command, native))).toEqual(expected);
  });

  it('makes each `-c` and `/c` a String object, and nothing else', () => {
    const result: unknown[] = toNativeChildCommand(
      ['sh', '-c', 'node a.js', '/c', '-C', '-cc', 'c'],
      native
    );
    expect(result.map(arg => typeof arg)).toEqual([
      'string',
      'object',
      'string',
      'object',
      'string',
      'string',
      'string',
    ]);
    expect(asText(result)).toEqual([
      'sh',
      '-c',
      'node a.js',
      '/c',
      '-C',
      '-cc',
      'c',
    ]);
  });

  describe('the default Node.js lookup', () => {
    it('does not leave VERCEL_NODE_EXEC_PATH in the environment', () => {
      // The lookup skips the program that runs this process, so it needs a
      // different `node` on `PATH`.
      const directory = mkdtempSync(join(tmpdir(), 'vc-native-node-'));
      const node = join(
        directory,
        process.platform === 'win32' ? 'node.exe' : 'node'
      );
      writeFileSync(node, '');
      chmodSync(node, 0o755);
      // `getNodeExecPath()` finds Node.js on `PATH` only with this variable.
      vi.stubEnv('VERCEL_VC_NATIVE', '1');
      vi.stubEnv('VERCEL_NODE_EXEC_PATH', undefined);
      vi.stubEnv('PATH', directory);
      try {
        expect(
          toNativeChildCommand(['node', 'a.js'], { isNative: true })
        ).toStrictEqual([node, 'a.js']);
        expect(process.env.VERCEL_NODE_EXEC_PATH).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
        rmSync(directory, { recursive: true, force: true });
      }
    });

    it('uses and keeps a VERCEL_NODE_EXEC_PATH from the caller', () => {
      vi.stubEnv('VERCEL_VC_NATIVE', '1');
      vi.stubEnv('VERCEL_NODE_EXEC_PATH', NODE);
      try {
        expect(
          toNativeChildCommand(['node', 'a.js'], { isNative: true })
        ).toStrictEqual([NODE, 'a.js']);
        expect(process.env.VERCEL_NODE_EXEC_PATH).toBe(NODE);
      } finally {
        vi.unstubAllEnvs();
      }
    });
  });
});

/**
 * The source text of the packager's `patchChildProcess`, the function that
 * wraps `child_process`, from one file of the pinned `@yao-pkg/pkg`.
 */
function readPatchChildProcess(preludeFile: string): string {
  const require = createRequire(import.meta.url);
  const packagerRoot = dirname(require.resolve('@yao-pkg/pkg/package.json'));
  const text = readFileSync(join(packagerRoot, 'prelude', preludeFile), 'utf8');
  const start = text.indexOf('function patchChildProcess(');
  expect(start, `patchChildProcess in ${preludeFile}`).toBeGreaterThan(-1);
  let depth = 0;
  for (let index = text.indexOf('{', start); index < text.length; index++) {
    if (text[index] === '{') depth++;
    if (text[index] === '}' && --depth === 0) {
      return text.slice(start, index + 1);
    }
  }
  throw new Error(`Could not read patchChildProcess from ${preludeFile}`);
}

/**
 * Runs the packager's wrapper on a fake `child_process` and returns what the
 * real `spawn` gets for a command.
 */
function wrapperSpawn(preludeFile: string, cliBinary: string) {
  const spawned = vi.fn();
  const fakeChildProcess = {
    spawn: spawned,
    spawnSync: vi.fn(),
    execFile: vi.fn(),
    execFileSync: vi.fn(),
    exec: vi.fn(),
    execSync: vi.fn(),
  };
  const fakeProcess = { execPath: cliBinary, argv: [cliBinary], env: {} };
  const patchChildProcess = new Function(
    'childProcess',
    'process',
    `${readPatchChildProcess(preludeFile)}; return patchChildProcess;`
  )(fakeChildProcess, fakeProcess);
  patchChildProcess('/snapshot/vercel/pkg.js');

  return (command: readonly unknown[]): string[] => {
    spawned.mockClear();
    fakeChildProcess.spawn(command[0], command.slice(1), { env: {} });
    const [file, args] = spawned.mock.calls[0];
    return asText([file, ...args]);
  };
}

/**
 * These tests run the packager's own wrapper from the pinned `@yao-pkg/pkg`.
 * `bootstrap-shared.js` is its source. `sea-bootstrap.bundle.js` has the copy
 * that the native binary runs. The tests fail when a packager upgrade changes
 * what the wrapper replaces.
 */
describe.each([
  ['bootstrap-shared.js'],
  ['sea-bootstrap.bundle.js'],
])('toNativeChildCommand against the packager wrapper in %s', preludeFile => {
  // The default install path on macOS has a space.
  const cliBinary =
    '/Users/me/Library/Application Support/com.vercel.cli/bin/vercel';
  const spawn = wrapperSpawn(preludeFile, cliBinary);

  it.each(
    REPLACED_BY_WRAPPER.map(command => [command])
  )('the wrapper puts the CLI binary into %j, and not after the guard', command => {
    // Without the guard: this is the fault.
    expect(spawn(command).join(' ')).toContain(cliBinary);

    // With the guard, the real `spawn` gets the text of the user's command.
    const expected =
      command[0] === 'node' ? [NODE, ...command.slice(1)] : command;
    expect(spawn(toNativeChildCommand(command, native))).toEqual(expected);
  });

  it.each(
    KEPT_BY_WRAPPER.map(command => [command])
  )('the wrapper and the guard both keep %j', command => {
    expect(spawn(command)).toEqual(command);
    expect(spawn(toNativeChildCommand(command, native))).toEqual(command);
  });
});

/**
 * One run with the real parts: the packager's wrapper on the real
 * `child_process`, the real `execa`, and real child processes. A script that
 * prints `CLI` stands for the CLI binary.
 */
describe.skipIf(process.platform === 'win32')(
  'toNativeChildCommand with real child processes',
  () => {
    const require = createRequire(import.meta.url);
    const childProcess = require('node:child_process');
    const wrapped = [
      'spawn',
      'spawnSync',
      'execFile',
      'execFileSync',
      'exec',
      'execSync',
    ] as const;
    const originals = new Map<string, unknown>();
    let directory: string;
    let cliBinary: string;
    // The tests run on Node.js, so its directory has a `node`.
    const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` };
    const printNode = 'console.log("NODE " + process.argv.slice(2).join("|"))';

    beforeAll(() => {
      directory = mkdtempSync(join(tmpdir(), 'vc-native-child-'));
      cliBinary = join(directory, 'vercel');
      writeFileSync(cliBinary, '#!/bin/sh\necho "CLI $*"\n');
      chmodSync(cliBinary, 0o755);
      writeFileSync(join(directory, 'print.js'), printNode);

      for (const name of wrapped) {
        originals.set(name, childProcess[name]);
      }
      const patchChildProcess = new Function(
        'childProcess',
        'process',
        `${readPatchChildProcess('sea-bootstrap.bundle.js')}; return patchChildProcess;`
      )(childProcess, { execPath: cliBinary, argv: [cliBinary], env: {} });
      patchChildProcess('/snapshot/vercel/pkg.js');
    });

    afterAll(() => {
      for (const name of wrapped) {
        childProcess[name] = originals.get(name);
      }
      rmSync(directory, { recursive: true, force: true });
    });

    async function run(command: string[]): Promise<string> {
      const [file, ...args] = command;
      const { stdout } = await execa(file, args, {
        cwd: directory,
        env,
        extendEnv: false,
      });
      return stdout;
    }

    const realNode = { isNative: true, resolveNode: () => process.execPath };

    it.each([
      [['node', 'print.js', 'a', 'b'], 'NODE a|b'],
      [['sh', '-c', 'node print.js a b'], 'NODE a|b'],
      [['sh', '-c', '"node" print.js a b'], 'NODE a|b'],
      // A program that is not a shell gets its arguments unchanged.
      [['node', 'print.js', '-c', 'node'], 'NODE -c|node'],
      [['echo', '-c', 'node'], '-c node'],
    ])('%j starts the CLI without the guard, and Node.js with it', async (command, expected) => {
      // Without the guard: the stand-in CLI starts, or its path is an argument.
      const before = await run(command);
      expect(before === expected).toBe(false);
      expect(before.startsWith('CLI') || before.includes(cliBinary)).toBe(true);

      expect(await run(toNativeChildCommand(command, realNode))).toBe(expected);
    });
  }
);
