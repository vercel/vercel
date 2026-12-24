import { readdir } from 'fs/promises';
import fs from 'fs-extra';
import { join } from 'path';
import type { VercelConfig } from '@vercel/client';
import type { Project } from '@vercel-internals/types';

type StaticSetting = 'framework' | 'buildCommand' | 'outputDirectory';

/**
 * Whether a folder deploy serves its files as they are: no framework, build
 * command, output or root directory remaps them, and no local routes or
 * rewrites could already handle `/`. Only then may `@vercel/client` add
 * `index.html` for the folder's only HTML page (`servePageAtRoot`), which
 * checks the files themselves.
 *
 * A link read from `.vercel/project.json` holds only that file's settings;
 * those are used rather than reading the project before every deploy.
 */
export function isStaticFolderDeploy(
  project: Partial<Pick<Project, StaticSetting>>,
  localConfig: VercelConfig,
  rootDirectory: string | null | undefined
): boolean {
  if (rootDirectory) return false;
  // A `proxy` may guard only the page's own path, which a new `/` would
  // bypass.
  if (
    localConfig.builds?.length ||
    localConfig.routes?.length ||
    localConfig.rewrites?.length ||
    localConfig.proxy
  ) {
    return false;
  }
  // `vercel.json` settings win over the project's, even when they clear one.
  const setting = (key: StaticSetting) =>
    Object.hasOwn(localConfig, key) ? localConfig[key] : project[key];
  const outputDirectory = setting('outputDirectory');
  return (
    !setting('framework') &&
    !setting('buildCommand') &&
    (!outputDirectory || outputDirectory === '.')
  );
}

/**
 * The same `/` alias for a static site's prebuilt output, which uploads as it
 * is (logged-out deploys build locally first): when the build only copied
 * files (see `isPlainStaticOutput`) and the output has exactly one HTML page,
 * at the top of `static/`, not named exactly `index.html` or `index.htm`,
 * write that page as `index.html` too.
 */
export async function aliasLonePageInOutput(outputDir: string): Promise<void> {
  if (!(await isPlainStaticOutput(outputDir))) return;
  const staticDir = join(outputDir, 'static');
  let entries: string[];
  try {
    entries = (await readdir(staticDir, { recursive: true })).map(entry =>
      entry.split('\\').join('/')
    );
  } catch {
    return;
  }
  const pages = entries.filter(entry => /\.html?$/i.test(entry));
  if (pages.length !== 1) return;
  const [page] = pages;
  if (page.includes('/') || page === 'index.html' || page === 'index.htm') {
    return;
  }
  if (!(await fs.stat(join(staticDir, page))).isFile()) return;
  await writeIndexCopy(staticDir, page);
}

/**
 * Whether `vercel build` only copied the folder's files: it ran nothing but
 * `@vercel/static` (no `package.json` build, which could write its own
 * routes), made no functions, and no route runs before the error phase. A
 * route there can deny, redirect, or rewrite a page's own path, which a new
 * `/` would bypass. Error-phase routes (the 404 page) only run for paths no
 * file serves.
 */
async function isPlainStaticOutput(outputDir: string): Promise<boolean> {
  if (await fs.pathExists(join(outputDir, 'functions'))) return false;
  const readJSON = (name: string) =>
    fs.readJSON(join(outputDir, name)).catch(() => null);
  const builds: unknown = (await readJSON('builds.json'))?.builds;
  if (
    !Array.isArray(builds) ||
    builds.length === 0 ||
    builds.some(build => build?.use !== '@vercel/static')
  ) {
    return false;
  }
  const config = await readJSON('config.json');
  const routes: unknown = config?.routes ?? [];
  if (!config || !Array.isArray(routes)) return false;
  const errorPhase = routes.findIndex(route => route?.handle === 'error');
  return errorPhase === 0 || routes.length === 0;
}

/**
 * Copies `dir/name` to `dir/index.html`. On a case-insensitive disk a name
 * like `INDEX.HTML` is already that file, so it's renamed instead, which makes
 * the folder list `index.html`.
 */
export async function writeIndexCopy(dir: string, name: string) {
  const page = join(dir, name);
  const index = join(dir, 'index.html');
  const existing = await fs.stat(index).catch(() => null);
  if (existing && existing.ino === (await fs.stat(page)).ino) {
    await fs.rename(page, index);
    return;
  }
  await fs.copy(page, index);
}
