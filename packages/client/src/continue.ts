import { join } from 'path';
import fs from 'fs-extra';
import { isRetryableNetworkError } from './utils/network-error';

import type {
  ArchiveFormat,
  Deployment,
  DeploymentEventType,
  FetchDispatcher,
  GetAuthHeaders,
  RetryAfterWaitInfo,
} from './types';
import { checkDeploymentStatus } from './check-deployment-status';
import { fetchApi, buildFileTree, createDebug, prepareFiles } from './utils';
import { hashes, mapToObject, FilesMap } from './utils/hashes';
import { isReady, isAliasAssigned } from './utils/ready-state';
import { uploadFiles, UploadProgress } from './upload';
import { DeploymentError } from './errors';
import { createTgzFiles } from './utils/archive';

/**
 * Continues a manual deployment by uploading build outputs and calling the
 * continue endpoint. Waits for READY state unless the caller stops consuming
 * events early.
 */
export async function* continueDeployment(options: {
  dispatcher?: FetchDispatcher;
  apiUrl?: string;
  debug?: boolean;
  deploymentId: string;
  path: string;
  teamId?: string;
  token: string;
  /**
   * Builds the auth headers for each API request, retries included. When
   * unset, requests send `authorization: Bearer <token>`.
   */
  getAuthHeaders?: GetAuthHeaders;
  userAgent?: string;
  vercelOutputDir?: string;
  archive?: ArchiveFormat;
  noRetry?: boolean;
  onRetryAfterWait?: (info: RetryAfterWaitInfo) => void;
}): AsyncIterableIterator<{
  type: DeploymentEventType;
  payload: any;
  code?: string;
}> {
  const debug = createDebug(options.debug);
  debug(`Continuing deployment: ${options.deploymentId}`);
  const outputDir =
    options.vercelOutputDir || join(options.path, '.vercel', 'output');

  /**
   * We need to ensure that the output directory exists before proceeding with
   * the continuation. This is important because we only allow continuing for
   * prebuilt deployments.
   */
  if (!(await fs.pathExists(outputDir))) {
    return yield {
      type: 'error',
      payload: new DeploymentError({
        code: 'output_dir_not_found',
        message: `Output directory not found at ${outputDir}. Run 'vercel build' first.`,
      }),
    };
  }

  const { fileList, warning, referenceWarning } = await buildFileTree(
    options.path,
    { isDirectory: true, prebuilt: true, vercelOutputDir: outputDir },
    debug
  );

  if (warning) {
    debug('Yielding a prebuilt filePathMap ignore warning');
    yield {
      type: 'warning',
      payload: warning,
      code: 'PREBUILT_FILEPATHMAP_IGNORED',
    };
  }

  if (referenceWarning) {
    debug('Yielding a prebuilt skipped references warning');
    yield {
      type: 'warning',
      payload: referenceWarning,
      code: 'PREBUILT_REFERENCE_SKIPPED',
    };
  }

  /**
   * Files that must be sent individually (outside the tar archive) so the
   * API can inspect them before the build starts.
   */
  const provisionJsonPath = join(outputDir, 'provision.json');
  const unbundledFiles = fileList.filter(f => f === provisionJsonPath);

  let files: FilesMap;
  if (options.archive === 'tgz') {
    files = await createTgzFiles(options.path, fileList, debug, unbundledFiles);
    // Hash excluded files individually and merge them into the FilesMap
    if (unbundledFiles.length > 0) {
      const individualFiles = await hashes(
        unbundledFiles,
        undefined,
        options.path
      );
      for (const [sha, entry] of individualFiles) {
        files.set(sha, entry);
      }
    }
  } else {
    files = await hashes(fileList, undefined, options.path);
  }
  debug(`Calculated ${files.size} unique hashes`);
  yield { type: 'hashes-calculated', payload: mapToObject(files) };

  let deployment: Deployment | undefined;
  let result = await postContinue({
    deploymentId: options.deploymentId,
    files,
    outputDir,
    path: options.path,
    token: options.token,
    getAuthHeaders: options.getAuthHeaders,
    teamId: options.teamId,
    apiUrl: options.apiUrl,
    userAgent: options.userAgent,
    dispatcher: options.dispatcher,
    debug: options.debug,
  });

  if (result.type === 'missing_files') {
    debug(`Uploading ${result.missing.length} missing files...`);

    const uploads = result.missing.map(
      sha => new UploadProgress(sha, files.get(sha)!)
    );

    yield {
      type: 'file-count',
      payload: { total: files, missing: result.missing, uploads },
    };

    for await (const event of uploadFiles({
      dispatcher: options.dispatcher,
      apiUrl: options.apiUrl,
      debug: options.debug,
      teamId: options.teamId,
      token: options.token,
      getAuthHeaders: options.getAuthHeaders,
      userAgent: options.userAgent,
      shas: result.missing,
      files,
      uploads,
    })) {
      if (event.type === 'error') {
        return yield event;
      }
      yield event;
    }

    yield { type: 'all-files-uploaded', payload: files };

    result = await postContinue({
      deploymentId: options.deploymentId,
      files,
      outputDir,
      path: options.path,
      token: options.token,
      getAuthHeaders: options.getAuthHeaders,
      teamId: options.teamId,
      apiUrl: options.apiUrl,
      userAgent: options.userAgent,
      dispatcher: options.dispatcher,
      debug: options.debug,
    });

    if (result.type === 'missing_files') {
      return yield {
        type: 'error',
        payload: {
          code: 'missing_files',
          message: 'Missing files',
          missing: result.missing,
        },
      };
    }
  }

  if (result.type === 'error') {
    return yield { type: 'error', payload: result.error };
  }

  if (result.type === 'success') {
    deployment = result.deployment;
    yield { type: 'created', payload: deployment };
  }

  if (!deployment) {
    return yield {
      type: 'error',
      payload: new DeploymentError({
        code: 'continue_failed',
        message: 'Failed to continue deployment after uploading files',
      }),
    };
  }

  if (isReady(deployment) && isAliasAssigned(deployment)) {
    yield { type: 'ready', payload: deployment };
    return yield { type: 'alias-assigned', payload: deployment };
  }

  yield* checkDeploymentStatus(deployment, {
    dispatcher: options.dispatcher,
    apiUrl: options.apiUrl,
    debug: options.debug,
    path: options.path,
    teamId: options.teamId,
    token: options.token,
    getAuthHeaders: options.getAuthHeaders,
    userAgent: options.userAgent,
    noRetry: options.noRetry,
    onRetryAfterWait: options.onRetryAfterWait,
  });
}

async function postContinue(options: Parameters<typeof postContinueOnce>[0]) {
  try {
    return await postContinueOnce(options);
  } catch (error) {
    if (!isRetryableNetworkError(error)) throw error;
    // A lost response does not mean the server stopped processing the request.
    throw Object.assign(
      new DeploymentError({
        code: 'deployment_continue_unavailable',
        message: `Could not confirm whether deployment ${options.deploymentId} was resumed. Run 'vercel inspect ${options.deploymentId}' to check its status before retrying.`,
      }),
      { cause: error }
    );
  }
}

async function postContinueOnce(options: {
  dispatcher?: FetchDispatcher;
  apiUrl?: string;
  debug?: boolean;
  deploymentId: string;
  files: FilesMap;
  outputDir: string;
  path: string;
  teamId?: string;
  token: string;
  getAuthHeaders?: GetAuthHeaders;
  userAgent?: string;
}): Promise<
  | { type: 'success'; deployment: Deployment }
  | { type: 'missing_files'; missing: string[] }
  | { type: 'error'; error: any }
> {
  const debug = createDebug(options.debug);

  debug(`Calling continue deployment endpoint for ${options.deploymentId}`);
  const response = await fetchApi(
    `/deployments/${options.deploymentId}/continue${
      options.teamId ? `?teamId=${options.teamId}` : ''
    }`,
    options.token,
    {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        files: prepareFiles(options.files, {
          isDirectory: true,
          path: options.path,
          token: options.token,
        }),
      }),
      apiUrl: options.apiUrl,
      userAgent: options.userAgent,
      dispatcher: options.dispatcher,
      getAuthHeaders: options.getAuthHeaders,
    },
    options.debug
  );

  let result;
  try {
    result = await response.json();
  } catch (error) {
    if (isRetryableNetworkError(error)) throw error;
    return {
      type: 'error',
      error: new Error('Invalid JSON response from continue endpoint'),
    };
  }

  if (!response.ok || result.error) {
    if (
      result.error?.code === 'missing_files' ||
      result.code === 'missing_files'
    ) {
      debug(
        `Continue deployment returned missing_files: ${(result.error?.missing || result.missing || []).length} files`
      );
      return {
        type: 'missing_files',
        missing: result.error?.missing || result.missing || [],
      };
    }

    debug('Continue deployment request failed');
    return {
      type: 'error',
      error: result.error
        ? { ...result.error, status: response.status }
        : { ...result, status: response.status },
    };
  }

  debug('Continue deployment succeeded');
  return { type: 'success', deployment: result };
}
