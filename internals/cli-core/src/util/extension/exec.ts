import which from 'which';
import execa from 'execa';
import { randomBytes } from 'crypto';
import { dirname } from 'path';
import { listen } from 'async-listen';
import { scanParentDirs, walkParentDirs } from '@vercel/build-utils';
import { createProxy } from './proxy';
import type Client from '../client';
import output from '../../output-manager';
import { errorToString } from '@vercel/error-utils';

/**
 * Finds the `vercel-<name>` executable of a Vercel CLI Extension: first in
 * the `node_modules/.bin` directories above `cwd`, then on the `PATH`.
 */
export async function findExtension(
  name: string,
  cwd: string
): Promise<string | null> {
  const extensionCommand = `vercel-${name}`;
  const { packageJsonPath, lockfilePath } = await scanParentDirs(cwd);
  const baseFile = lockfilePath || packageJsonPath;
  let extensionPath: string | null = null;

  if (baseFile) {
    // Scan `node_modules/.bin` works for npm / pnpm / yarn v1
    // TOOD: add support for Yarn PnP
    extensionPath = await walkParentDirs({
      base: dirname(baseFile),
      start: cwd,
      filename: `node_modules/.bin/${extensionCommand}`,
    });
  }

  if (!extensionPath) {
    // Attempt global `$PATH` lookup
    extensionPath = which.sync(extensionCommand, { nothrow: true });
  }

  return extensionPath;
}

/**
 * Attempts to execute a Vercel CLI Extension.
 *
 * If the extension was found and executed, then the
 * exit code is returned.
 *
 * If the program could not be found, then an `ENOENT`
 * error is thrown. Pass `extensionPath` when it was already found.
 */
export async function execExtension(
  client: Client,
  name: string,
  args: string[],
  cwd: string,
  extensionPath?: string
): Promise<number> {
  const { debug, error } = output;
  const extensionCommand = `vercel-${name}`;
  extensionPath ??= (await findExtension(name, cwd)) ?? undefined;

  if (!extensionPath) {
    debug(`failed to find extension command with name "${extensionCommand}"`);
    throw new ENOENT(extensionCommand);
  }

  debug(`invoking extension: ${extensionPath}`);

  const proxyToken = randomBytes(32).toString('hex');
  const proxy = createProxy(client, proxyToken);
  proxy.once('close', () => {
    debug(`extension proxy server shut down`);
  });

  const proxyUrl = await listen(proxy, { port: 0, host: '127.0.0.1' });
  const proxyOrigin = proxyUrl.href.replace(/\/$/, '');
  const VERCEL_API = `${proxyOrigin}/${proxyToken}`;
  debug(`extension proxy server listening at ${proxyOrigin}`);
  let exitCode = 0;

  try {
    const result = await execa(extensionPath, args, {
      cwd,
      stdio: 'inherit',
      reject: false,
      env: {
        ...process.env,
        VERCEL_API,
        // TODO:
        //   VERCEL_SCOPE
        //   VERCEL_DEBUG
        //   VERCEL_HELP
      },
    });
    exitCode = result.exitCode;
    debug(`extension command exited with code ${exitCode}`);
  } catch (err: unknown) {
    error(
      `Vercel CLI extension ${JSON.stringify(extensionCommand)} failed:\n${errorToString(err)}`
    );
    exitCode = 1;
  } finally {
    proxy.close();
  }

  return exitCode;
}

class ENOENT extends Error {
  code = 'ENOENT';
  constructor(command: string) {
    super(`Command "${command}" not found`);
  }
}
