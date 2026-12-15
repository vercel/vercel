import { lstat, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { debug } from '@vercel/build-utils';

async function readNpmRc(path: string) {
  try {
    const stat = await lstat(path);
    if (!stat.isFile()) {
      throw new Error(
        'Cannot configure npm auth: .npmrc is not a regular file'
      );
    }
    return Uint8Array.from(await readFile(path));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return null;
  }
}

export async function withNpmAuth<T>(
  directory: string,
  token: string | undefined,
  run: () => Promise<T>
): Promise<T> {
  if (!token) return run();

  const path = join(directory, '.npmrc');
  const original = await readNpmRc(path);

  try {
    // Some pnpm versions do not expand credentials in project .npmrc files.
    await writeFile(path, [
      original ?? new Uint8Array(0),
      `\n//registry.npmjs.org/:_authToken=${token}\n`,
    ]);
    debug('Found NPM_AUTH_TOKEN in environment, creating .npmrc');
    return await run();
  } finally {
    if (original === null) {
      await rm(path, { force: true });
    } else {
      await writeFile(path, original);
    }
  }
}
