import { isErrnoException } from '@vercel/error-utils';
import { lstatSync } from 'fs-extra';
import { dirname, isAbsolute, join, relative, sep } from 'path';
import { DeploymentError } from './errors';
import type { VercelClientOptions } from './types';
import { buildFileTree, type Debug } from './utils';
import { createTgzFiles } from './utils/archive';
import { hashes, type FilesMap } from './utils/hashes';

type CollectDeploymentFilesOptions = Pick<
  VercelClientOptions,
  | 'archive'
  | 'bulkRedirectsPath'
  | 'isDirectory'
  | 'prebuilt'
  | 'projectName'
  | 'rootDirectory'
  | 'servePageAtRoot'
  | 'vercelOutputDir'
>;

export interface CollectedDeploymentFiles {
  fileList: string[];
  filesMap: FilesMap;
  workPath: string;
  isDirectory: boolean;
  ignoreList: string[];
  warning?: string;
  referenceWarning?: string;
}

export function assertDeploymentPath(
  path: VercelClientOptions['path'] | undefined,
  debug: Debug
): asserts path is VercelClientOptions['path'] {
  if (typeof path !== 'string' && !Array.isArray(path)) {
    debug(
      `Error: 'path' is expected to be a string or an array. Received ${typeof path}`
    );
    throw new DeploymentError({
      code: 'missing_path',
      message: 'Path not provided',
    });
  }
}

export async function collectDeploymentFiles(
  path: VercelClientOptions['path'] | undefined,
  clientOptions: CollectDeploymentFilesOptions,
  debug: Debug
): Promise<CollectedDeploymentFiles> {
  assertDeploymentPath(path, debug);

  const isDirectory = !Array.isArray(path) && lstatSync(path).isDirectory();
  clientOptions.isDirectory = isDirectory;

  if (Array.isArray(path)) {
    for (const filePath of path) {
      if (!isAbsolute(filePath)) {
        throw new DeploymentError({
          code: 'invalid_path',
          message: `Provided path ${filePath} is not absolute`,
        });
      }
    }
  } else if (!isAbsolute(path)) {
    throw new DeploymentError({
      code: 'invalid_path',
      message: `Provided path ${path} is not absolute`,
    });
  }

  if (isDirectory && !Array.isArray(path)) {
    debug(`Provided 'path' is a directory.`);
  } else if (Array.isArray(path)) {
    debug(`Provided 'path' is an array of file paths`);
  } else {
    debug(`Provided 'path' is a single file`);
  }

  const { fileList, ignoreList, warning, referenceWarning } =
    await buildFileTree(path, clientOptions, debug);
  const workPath = typeof path === 'string' ? path : path[0];

  let filesMap: FilesMap;
  try {
    filesMap =
      clientOptions.archive === 'tgz'
        ? await createTgzFiles(workPath, fileList, debug)
        : await hashes(fileList, undefined, workPath);
  } catch (err: unknown) {
    if (
      clientOptions.prebuilt &&
      isErrnoException(err) &&
      err.code === 'ENOENT' &&
      err.path
    ) {
      const errPath = relative(workPath, err.path);
      err.message = `File does not exist: "${relative(workPath, errPath)}"`;
      if (errPath.split(sep).includes('node_modules')) {
        err.message = `Please ensure project dependencies have been installed:\n${err.message}`;
      }
    }
    throw err;
  }

  if (
    clientOptions.servePageAtRoot &&
    !clientOptions.prebuilt &&
    clientOptions.archive !== 'tgz' &&
    typeof path === 'string'
  ) {
    addRootPageAlias(filesMap, isDirectory ? path : dirname(path), debug);
  }

  return {
    fileList,
    filesMap,
    workPath,
    isDirectory,
    ignoreList,
    warning,
    referenceWarning,
  };
}

/**
 * Adds `index.html` as a second name for the only HTML page of a plain HTML
 * site, so `/` serves it. See `servePageAtRoot`.
 */
export function addRootPageAlias(
  filesMap: FilesMap,
  root: string,
  debug: Debug
): void {
  let page: { names: string[]; name: string } | undefined;
  for (const file of filesMap.values()) {
    for (const name of file.names) {
      const rel = relative(root, name).split(sep).join('/');
      // Routing Middleware may guard only the page's own path, which a new
      // `/` would bypass.
      if (
        rel === 'package.json' ||
        rel === 'middleware.js' ||
        rel === 'middleware.ts' ||
        rel.startsWith('api/') ||
        rel.startsWith('public/')
      ) {
        return;
      }
      const lower = rel.toLowerCase();
      if (!lower.endsWith('.html') && !lower.endsWith('.htm')) continue;
      // Paths are case-sensitive: only these exact names serve `/`.
      if (
        page ||
        rel.includes('/') ||
        rel === 'index.html' ||
        rel === 'index.htm'
      ) {
        return;
      }
      page = { names: file.names, name: rel };
    }
  }
  if (!page) return;
  debug(`Also uploading "${page.name}" as "index.html" so / serves it`);
  // Keep the real path first: streamed uploads read from `names[0]`.
  page.names.push(join(root, 'index.html'));
}
