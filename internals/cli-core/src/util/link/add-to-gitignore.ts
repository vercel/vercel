import os from 'os';
import { join } from 'path';
import { readFile, writeFile } from 'fs-extra';
import { lstat } from 'fs/promises';
import { VERCEL_DIR } from '../projects/link';

export async function addToGitIgnore(path: string, ignore = VERCEL_DIR) {
  let isGitIgnoreUpdated = false;
  try {
    const gitIgnorePath = join(path, '.gitignore');
    const stat = await lstat(gitIgnorePath).catch(() => null);
    if (stat?.isSymbolicLink()) {
      return false;
    }

    let gitIgnore =
      (await readFile(gitIgnorePath, 'utf8').catch(() => null)) ?? '';
    const EOL = gitIgnore.includes('\r\n') ? '\r\n' : os.EOL;
    let contentModified = false;

    if (!gitIgnore.split(EOL).includes(ignore)) {
      gitIgnore += `${
        gitIgnore.endsWith(EOL) || gitIgnore.length === 0 ? '' : EOL
      }${ignore}${EOL}`;
      contentModified = true;
    }

    if (contentModified) {
      await writeFile(gitIgnorePath, gitIgnore);
      isGitIgnoreUpdated = true;
    }
  } catch (_error) {
    // ignore errors since this is non-critical
  }
  return isGitIgnoreUpdated;
}
