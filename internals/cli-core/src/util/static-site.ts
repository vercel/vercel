import type { Dirent } from 'fs';
import { access, readdir } from 'fs/promises';
import { join } from 'path';
import readConfig, { type ReadConfigOptions } from './config/read-config';

export interface StaticSite {
  /** The folder that's served: `public` when it exists, else the root. */
  outputDirectory: 'public' | '.';
}

/**
 * Whether `dir` is a plain static site, deployed as it is with nothing to
 * install or build: no `package.json`, no `api/` functions, and an `.html` or
 * `.htm` page in the folder that's served. When `public/` exists only it is
 * served, so the page must be there. It isn't one when a direct subfolder has
 * a `package.json` (the real app may live there, with a placeholder page at
 * the root), or when `vercel.json` sets `builds` or a setting that builds or
 * moves the output. Callers check that no framework was detected first.
 */
export async function detectStaticSite(
  dir: string,
  options: ReadConfigOptions = {}
): Promise<StaticSite | null> {
  const entries = await readEntries(dir);
  if (!entries) return null;
  const has = (name: string, isDir: boolean) =>
    entries.some(e => e.name === name && e.isDirectory() === isDir);
  if (has('package.json', false) || has('api', true)) return null;

  const outputDirectory = has('public', true) ? 'public' : '.';
  const served =
    outputDirectory === 'public'
      ? await readEntries(join(dir, 'public'))
      : entries;
  const hasPage = served?.some(e => e.isFile() && /\.html?$/i.test(e.name));
  if (!hasPage) return null;
  if (await hasSubfolderApp(dir, entries)) return null;
  if (await configBuildsOrMovesOutput(dir, options)) return null;
  return { outputDirectory };
}

async function hasSubfolderApp(dir: string, entries: Dirent[]) {
  const folders = entries.filter(
    e =>
      e.isDirectory() &&
      !e.name.startsWith('.') &&
      e.name !== 'node_modules' &&
      e.name !== 'public'
  );
  const found = await Promise.all(
    folders.map(e =>
      access(join(dir, e.name, 'package.json')).then(
        () => true,
        () => false
      )
    )
  );
  return found.includes(true);
}

async function configBuildsOrMovesOutput(
  dir: string,
  options: ReadConfigOptions
): Promise<boolean> {
  const config = await readConfig(dir, options);
  // An unreadable config isn't known to be static.
  if (config instanceof Error) return true;
  return Boolean(
    config &&
      (config.builds?.length ||
        config.framework ||
        config.buildCommand ||
        config.installCommand ||
        config.outputDirectory)
  );
}

async function readEntries(dir: string): Promise<Dirent[] | null> {
  try {
    return await readdir(dir, { withFileTypes: true });
  } catch {
    return null;
  }
}
