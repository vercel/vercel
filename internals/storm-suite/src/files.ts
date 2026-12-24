import { readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every file under `dir` as a sorted relative POSIX path, plus each empty
 * directory with a trailing `/`. Symlinks are listed, not followed.
 */
export function listFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (abs: string, rel: string): void => {
    const entries = readdirSync(abs, { withFileTypes: true });
    if (entries.length === 0 && rel) {
      out.push(`${rel}/`);
      return;
    }
    for (const entry of entries) {
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      // Dirent.isDirectory() is false for a symlink, so links aren't followed.
      if (entry.isDirectory()) walk(join(abs, entry.name), childRel);
      else out.push(childRel);
    }
  };
  walk(dir, '');
  return out.sort();
}
