import type {
  Deployment,
  GitMetadata,
  Org,
  Project,
  ProjectRollingRelease,
} from '@vercel-internals/types';
import {
  type ArchiveFormat,
  type DeploymentAliasAssignedEvent,
  type DeploymentOptions,
  type VercelClientOptions,
  DeploymentError,
  MIN_GZIP_BYTES,
  createDeployment,
} from '@vercel/client';
import { isErrorLike } from '@vercel/error-utils';
import bytes from 'bytes';
import chalk from 'chalk';
import { getFetchDispatcher } from '../fetch';
import { warnRetryAfterWait } from '../rate-limit-retry';
import type Now from '../../util';
import type { BuildLog } from '../logs';
import { progress } from '../output/progress';
import ua from '../ua';
import output from '../../output-manager';
import eraseLines from '../output/erase-lines';
import getProjectByNameOrId from '../projects/get-project-by-id-or-name';
import type { ProjectNotFound } from '../errors-ts';
import printEvents from '../events';
import { printAlignedLabel } from '../output/print-aligned-label';
import { printPrebuiltFilePathMapIgnoreWarning } from './print-prebuilt-filepathmap-warning';
import {
  PREBUILT_REFERENCE_SKIPPED,
  reportSkippedPrebuiltReferences,
} from './prebuilt-reference-warning';
import { DeployTelemetryClient } from '../telemetry/commands/deploy';
import {
  requestTraceAttributes,
  startTrace,
  type TraceContext,
} from '../telemetry/trace-context';
import { getDeploymentEnvironmentLabel } from './deployment-environment';
import {
  createStageRecorder,
  formatStageLine,
  stageOf,
} from './deployment-stages';

function printInspectUrl(inspectorUrl: string | null | undefined) {
  if (!inspectorUrl) {
    return;
  }

  // Timing belongs on the Build/Ready line, not on the URL line which is instant.
  printAlignedLabel('Inspect', chalk.cyan(inspectorUrl));
}

interface ProcessDeploymentOptions {
  now: Now;
  path: string;
  requestBody: DeploymentOptions;
  gitMetadata?: GitMetadata | Promise<GitMetadata | undefined>;
  quiet: boolean;
  force?: boolean;
  withCache?: boolean;
  org: Org;
  prebuilt: boolean;
  vercelOutputDir?: string;
  projectName: string;
  isSettingUpProject: boolean;
  archive?: ArchiveFormat;
  skipAutoDetectionConfirmation?: boolean;
  rootDirectory?: string | null;
  noWait?: boolean;
  withFullLogs?: boolean;
  anonymous?: boolean;
  bulkRedirectsPath?: string | null;
  manual?: boolean;
  jsonOutput?: boolean;
  printStages?: boolean;
  /** Print the Inspect and URL rows on stderr. `--json` turns them off. */
  printUrlRows?: boolean;
  servePageAtRoot?: boolean;
  linkedProject?: Project;
  lookUpLinkedProject?: () => Promise<Project | ProjectNotFound>;
  firstDeployment?: boolean;
}

// Requests the CLI makes while deploying are nested under the deploy span.
export default function processDeployment(options: ProcessDeploymentOptions) {
  return options.now._client.withTrace('vc.cli.deploy', trace =>
    deploy(options, trace)
  );
}

async function deploy(
  {
    org,
    projectName,
    isSettingUpProject,
    archive,
    skipAutoDetectionConfirmation,
    noWait,
    withFullLogs,
    anonymous,
    manual,
    jsonOutput,
    printStages,
    printUrlRows = true,
    linkedProject,
    lookUpLinkedProject,
    firstDeployment,
    gitMetadata,
    ...args
  }: ProcessDeploymentOptions,
  trace?: TraceContext
) {
  const {
    now,
    path,
    requestBody,
    force,
    withCache,
    quiet,
    prebuilt,
    vercelOutputDir,
    rootDirectory,
    bulkRedirectsPath,
    servePageAtRoot,
  } = args;

  const client = now._client;
  const telemetry = new DeployTelemetryClient({
    opts: { store: client.telemetryEventStore },
  });

  // The ▲ gutter belongs on the Aliased row, which only prints when we wait
  // for alias assignment and domains are auto-assigned. When that row won't
  // print (--no-wait, --skip-domain), fall back to ▲ on the Production row.
  const aliasedRowWillPrint =
    !noWait && requestBody.autoAssignCustomDomains !== false;

  const { env = {} } = requestBody;
  // @vercel/client reads the token through `getAuthHeaders`, which doesn't
  // refresh it. Refresh before the deployment starts, rather than relying on
  // the parallel project lookup to refresh later.
  await client.ensureAuthorized();
  const token = now._token;
  if (!token) {
    throw new Error('Missing authentication token');
  }

  const aliasAssignedController = new AbortController();
  const onAliasAssigned = (event: DeploymentAliasAssignedEvent) => {
    aliasAssignedController.abort(event);
  };

  const clientOptions: VercelClientOptions = {
    teamId: now.currentTeam ?? undefined,
    apiUrl: now._apiUrl,
    token,
    getAuthHeaders: client.getAuthHeaders,
    debug: output.isDebugEnabled(),
    userAgent: ua,
    path,
    force,
    withCache,
    prebuilt,
    vercelOutputDir,
    rootDirectory,
    skipAutoDetectionConfirmation,
    archive,
    dispatcher: getFetchDispatcher(),
    projectName,
    bulkRedirectsPath,
    manual,
    servePageAtRoot,
    aliasAssignedSignal: aliasAssignedController.signal,
    firstDeployment,
    noRetry: client.noRetry,
    onRetryAfterWait: info => {
      warnRetryAfterWait(info);
      if (client.stderr.isTTY) {
        output.spinner(deployingSpinnerVal, 0);
      }
    },
  };

  const deployingSpinnerVal = isSettingUpProject
    ? 'Setting up project'
    : `Deploying ${chalk.bold(
        org.slug ? `${org.slug}/${projectName}` : projectName
      )}`;
  output.spinner(deployingSpinnerVal, 0);

  // An agent gets no spinner, so the start of each stage prints as a line.
  const stages = createStageRecorder({
    onStart:
      printStages && output.spinnersHidden
        ? (name, previous) =>
            output.print(`${formatStageLine(name, previous)}\n`)
        : undefined,
  });
  stages.start('uploading');

  // collect indications to show the user once
  // the deployment is done
  const indications = [];
  let prebuiltFilePathMapWarning:
    | { code: 'PREBUILT_FILEPATHMAP_IGNORED'; message: string }
    | undefined;

  const cliWarnings = (now.cliWarnings ??= []);

  // `cliWarnings` is a CLI-only key. The API has its own `warnings` field.
  // Always set it, so that a payload cannot bring its own value.
  const attachPrebuiltWarnings = <T extends object>(payload: T) => {
    if (prebuiltFilePathMapWarning) {
      Object.assign(payload, { warning: prebuiltFilePathMapWarning });
    }
    // Each deployment that this function returns goes through here, so the
    // stage in progress ends here.
    Object.assign(payload, { cliWarnings, stages: stages.finish() });
    return payload;
  };

  let abortController: AbortController | undefined;

  function stopSpinner(): void {
    abortController?.abort();
    output.stopSpinner();
  }

  // Started after the token refresh above, so it runs alongside the upload.
  // With --no-wait nothing here waits for it; the caller reuses the result.
  const linkedProjectLookup = lookUpLinkedProject?.().then(
    project => ({ project }) as const,
    error => ({ error }) as const
  );
  let rollingRelease: ProjectRollingRelease | undefined =
    linkedProject?.rollingRelease;
  let project: Project | ProjectNotFound | undefined = linkedProjectLookup
    ? undefined
    : linkedProject;
  let latestLogMessage = '';

  async function resolveProject(): Promise<Project | ProjectNotFound> {
    if (!linkedProjectLookup) {
      return getProjectByNameOrId(client, projectName);
    }

    const result = await linkedProjectLookup;
    if ('error' in result) {
      throw result.error;
    }
    return result.project;
  }

  // Fixed deploy steps, timed from the SDK's progress events.
  let step: TraceContext | undefined;
  const startStep = (name?: string, attrs?: Record<string, string>) => {
    step?.span.stop();
    step = name ? startTrace(trace, name, attrs) : undefined;
  };

  // A creation request with a body that the client can compress is a
  // request span of the step that sends it. A deployment sends the same body
  // before and after the file upload, and only the later request can be gzip.
  // So a later request with a lower `byte_count` shows a compressed body, and
  // its duration shows what the compression saves.
  let creationRequests = 0;
  clientOptions.onCreationRequest = decodedBytes => {
    const attempt = String(++creationRequests);
    if (decodedBytes < MIN_GZIP_BYTES) return;
    const request = startTrace(step, 'vc.cli.api.request', {
      ...requestTraceAttributes('/v13/deployments', 'POST'),
      attempt,
    });
    return ({ bytes, gzip, status }) => {
      // A 400 is the usual answer while files are missing. The telemetry
      // bridge marks a span with a status of 400 or more as failed, so that
      // status is left out. A gzip request is not sent while files are
      // missing, so its 400 is recorded.
      const expected = status === 400 && !gzip;
      request?.span.setAttributes({
        byte_count: String(bytes),
        http_status_code: status && !expected ? String(status) : undefined,
        error: status ? undefined : 'true',
      });
      request?.span.stop();
    };
  };

  try {
    startStep('vc.cli.deploy.collect_files');
    const deploymentOptions = Promise.resolve(gitMetadata).then(
      gitMetadata => ({
        ...requestBody,
        ...(gitMetadata === undefined ? {} : { gitMetadata }),
      })
    );
    for await (const event of createDeployment(
      clientOptions,
      deploymentOptions
    )) {
      if (
        event.type === 'warning' &&
        'code' in event &&
        event.code === 'PREBUILT_FILEPATHMAP_IGNORED'
      ) {
        const message = String(event.payload);
        prebuiltFilePathMapWarning = {
          code: 'PREBUILT_FILEPATHMAP_IGNORED',
          message,
        };
        printPrebuiltFilePathMapIgnoreWarning(message, telemetry);
        if (client.stderr.isTTY) {
          output.spinner(deployingSpinnerVal, 0);
        }
        continue;
      }

      if (
        event.type === 'warning' &&
        'code' in event &&
        event.code === PREBUILT_REFERENCE_SKIPPED
      ) {
        const message = String(event.payload);
        // `createDeploy` can start the deployment again. Report it one time.
        if (!cliWarnings.some(warning => warning.message === message)) {
          cliWarnings.push(reportSkippedPrebuiltReferences(message));
          if (client.stderr.isTTY) {
            output.spinner(deployingSpinnerVal, 0);
          }
        }
        continue;
      }

      if (
        event.type === 'error' ||
        event.type === 'canceled' ||
        event.type === 'blocked' ||
        event.type === 'checks-v2-failed' ||
        event.type === 'checks-conclusion-failed'
      ) {
        trace?.span.setAttributes({ error: 'true' });
        step?.span.setAttributes({ error: 'true' });
      }
      if (['tip', 'notice', 'warning'].includes(event.type)) {
        indications.push(event);
      }
      if (event.type === 'hashes-calculated') {
        startStep('vc.cli.deploy.upload');
      }
      if (event.type === 'ready') startStep('vc.cli.deploy.alias');

      if (event.type === 'file-count') {
        const { total, missing, uploads } = event.payload;
        output.debug(`Total files ${total.size}, ${missing.length} changed`);

        const missingSize = missing
          .map((sha: string) => {
            const file = total.get(sha);
            // Large files are streamed and have no in-memory `data`; fall back
            // to the recorded `size`.
            return file?.data?.length ?? file?.size ?? 0;
          })
          .reduce((a: number, b: number) => a + b, 0);
        const totalSizeHuman = bytes.format(missingSize, { decimalPlaces: 1 });
        step?.span.setAttributes({
          file_count: String(missing.length),
          byte_count: String(missingSize),
        });

        // When stderr is not a TTY then we only want to
        // print upload progress in 25% increments
        let nextStep = 0;
        const stepSize = now._client.stderr.isTTY ? 0 : 0.25;

        const updateProgress = () => {
          const uploadedBytes = uploads.reduce((acc: number, e: any) => {
            return acc + e.bytesUploaded;
          }, 0);

          const bar = progress(uploadedBytes, missingSize);
          if (!bar) {
            output.spinner(deployingSpinnerVal, 0);
          } else {
            const uploadedHuman = bytes.format(uploadedBytes, {
              decimalPlaces: 1,
              fixedDecimals: true,
            });
            const percent = uploadedBytes / missingSize;
            if (percent >= nextStep) {
              output.spinner(
                `Uploading ${chalk.reset(
                  `[${bar}] (${uploadedHuman}/${totalSizeHuman})`
                )}`,
                0
              );
              nextStep += stepSize;
            }
          }
        };

        uploads.forEach((e: any) => e.on('progress', updateProgress));
        updateProgress();
      }

      if (event.type === 'file-uploaded') {
        const { file } = event.payload;
        output.debug(
          `Uploaded: ${file.names.join(' ')} (${bytes(
            file.data?.length ?? file.size ?? 0
          )})`
        );
      }

      if (event.type === 'created') {
        startStep('vc.cli.deploy.build');
        const deployment: Deployment = event.payload;

        if (anonymous) {
          trace?.span.setAttributes({
            phase:
              process.env.CI === 'true'
                ? 'temporary_created_ci'
                : 'temporary_created_non_ci',
          });
        }

        now.url = deployment.url;

        stopSpinner();

        // Anonymous deployment URLs sit behind the pool team's auth wall;
        // the production alias printed on `alias-assigned` is the only
        // reachable URL.
        if (!anonymous) {
          if (printUrlRows) {
            printInspectUrl(deployment.inspectorUrl);
          }

          const isProdDeployment = deployment.target === 'production';
          const previewUrl = `https://${deployment.url}`;

          // A blocked deployment never serves its URL, so skip the URL row,
          // the stdout URL, and the first-deployment notice; the caller
          // reports the block.
          const isBlocked = deployment.readyState === 'BLOCKED';

          // When the user did not explicitly request a production deployment
          // (no `--prod` / `--target=production`) but the API returned one
          // anyway, surface a notice. This happens on a project's first
          // deployment because the API assigns it to production when no prior
          // production deployment exists.
          if (
            !isBlocked &&
            isProdDeployment &&
            requestBody.target !== 'production'
          ) {
            indications.push({
              type: 'notice',
              payload:
                'This is your project\u2019s first deployment, so it was assigned to production. Future deployments will be preview deployments unless you use --prod.',
              link: 'https://vercel.com/docs/deployments/environments',
            });
          }

          if (!isBlocked) {
            if (printUrlRows) {
              printAlignedLabel(
                getDeploymentEnvironmentLabel(deployment),
                chalk.cyan(previewUrl),
                isProdDeployment && !aliasedRowWillPrint ? { gutter: '▲' } : {}
              );
            }

            if (!jsonOutput && (quiet || process.env.FORCE_TTY === '1')) {
              process.stdout.write(`https://${event.payload.url}`);
            }
          }
        }

        if (noWait) {
          (
            deployment as Deployment & { indications: typeof indications }
          ).indications = indications;
          return attachPrebuiltWarnings(deployment);
        }

        const stage = stageOf(deployment.readyState);
        if (stage) stages.start(stage);

        latestLogMessage =
          deployment.readyState === 'QUEUED' ? 'Queued…' : 'Building…';

        if (withFullLogs && !anonymous) {
          const { displayBuildLogs } = await import('../logs');
          let promise: Promise<void>;
          ({ abortController, promise } = displayBuildLogs(
            client,
            deployment,
            true,
            onAliasAssigned
          ));
          promise.catch(error =>
            output.warn(`Failed to read build logs: ${error}`)
          );
        } else if (!anonymous) {
          const { parseLogLines } = await import('../logs');
          abortController = new AbortController();
          const promise = printEvents(
            client,
            deployment.id,
            {
              mode: 'logs',
              onAliasAssigned,
              onEvent: (event: BuildLog) => {
                if (!event.created) return;
                const lines = parseLogLines(event);
                const message = lines[0];
                if (message) {
                  latestLogMessage = message;
                  output.spinner(latestLogMessage, 0);
                }
              },
              quiet: false,
              findOpts: { direction: 'forward', follow: true },
            },
            abortController
          );
          promise.catch(error =>
            output.warn(`Failed to read build logs: ${error}`)
          );
        }
        output.spinner(latestLogMessage, 0);
      }

      if (event.type === 'building') stages.start('building');

      if (event.type === 'building' && !withFullLogs) {
        output.spinner(latestLogMessage || 'Building…', 0);
      }

      if (event.type === 'canceled') {
        stopSpinner();
        return attachPrebuiltWarnings(event.payload);
      }

      // A blocked deployment never builds; the caller reports it.
      if (event.type === 'blocked') {
        stopSpinner();
        return attachPrebuiltWarnings(event.payload);
      }

      if (
        project === undefined &&
        (!linkedProjectLookup || event.type === 'ready')
      ) {
        project = await resolveProject();
        rollingRelease = (project as Project)?.rollingRelease;
      }

      if (event.type === 'ready' && rollingRelease) {
        output.spinner('Releasing…', 0);
        stopSpinner();
        event.payload.indications = indications;
        return attachPrebuiltWarnings(event.payload);
      }

      if (event.type === 'ready') stages.start('aliasing');

      if (event.type === 'ready' && !withFullLogs) {
        const v1ChecksPending =
          event.payload.checksState &&
          event.payload.checksState !== 'completed';
        const v2ChecksPending =
          event.payload.checks?.['deployment-alias']?.state === 'pending';

        // Keep the event stream open while polling waits for alias assignment.
        output.stopSpinner();
        // Reprints the URL row below the cleared spinner. Without a spinner
        // the row is already last, and erasing would remove real output.
        if (!anonymous && !output.spinnersHidden && printUrlRows) {
          process.stderr.write(eraseLines(2));
          const isProdDeployment = event.payload.target === 'production';
          const previewUrl = `https://${event.payload.url}`;
          printAlignedLabel(
            getDeploymentEnvironmentLabel(event.payload),
            chalk.cyan(previewUrl),
            isProdDeployment && !aliasedRowWillPrint ? { gutter: '▲' } : {}
          );
        }

        if (v1ChecksPending || v2ChecksPending) {
          output.spinner('Running Checks…', 0);
        } else {
          output.spinner('Completing…', 0);
        }
      }

      // v1 checks running
      if (event.type === 'checks-running' && !withFullLogs) {
        output.spinner('Running Checks…', 0);
      }

      // v1 checks failed
      if (event.type === 'checks-conclusion-failed') {
        stopSpinner();
        return attachPrebuiltWarnings(event.payload);
      }

      if (event.type === 'checks-v2-failed') {
        stopSpinner();
        return attachPrebuiltWarnings(event.payload);
      }

      // Handle error events
      if (event.type === 'error') {
        stopSpinner();

        // `vercel deploy <file>` rejects `--archive`, so don't suggest it there.
        // The CLI sets `meta.singleFile` on those deployments.
        if (!archive && !requestBody.meta?.singleFile) {
          const maybeError = handleErrorSolvableWithArchive(event.payload);
          if (maybeError) {
            throw maybeError;
          }
        }

        const error = await now.handleDeploymentError(event.payload, {
          env,
        });

        if (error.code === 'missing_project_settings') {
          return error;
        }

        if (error.code === 'forbidden') {
          return error;
        }

        throw error;
      }

      // Handle alias-assigned event
      if (event.type === 'alias-assigned') {
        stopSpinner();

        if (
          event.payload.target === 'production' &&
          event.payload.alias &&
          event.payload.alias.length > 0
        ) {
          const primaryDomain = event.payload.alias[0];
          const prodUrl = `https://${primaryDomain}`;
          if (printUrlRows) {
            if (anonymous) {
              // Separates the URL from whatever the local build just printed.
              output.print('\n');
            }
            printAlignedLabel(
              anonymous ? 'Temporary' : 'Aliased',
              chalk.cyan(prodUrl),
              {
                gutter: '▲',
              }
            );
          }
          if (
            anonymous &&
            !jsonOutput &&
            (quiet || process.env.FORCE_TTY === '1')
          ) {
            process.stdout.write(prodUrl);
          }
        }

        event.payload.indications = indications;
        return attachPrebuiltWarnings(event.payload);
      }
    }
  } catch (err) {
    step?.span.setAttributes({ error: 'true' });
    stopSpinner();
    throw err;
  } finally {
    startStep();
  }
}

export const archiveSuggestionText =
  'Try using `--archive=tgz` to limit the amount of files you upload.';

export class UploadErrorMissingArchive extends Error {
  link = 'https://vercel.com/docs/cli/deploy#archive';
}

export function handleErrorSolvableWithArchive(error: unknown) {
  if (isErrorLike(error)) {
    const isUploadRateLimit =
      'errorName' in error &&
      typeof error.errorName === 'string' &&
      error.errorName.startsWith('api-upload-');
    const isTooManyFilesLimit =
      'code' in error && error.code === 'too_many_files';
    // A file that exceeds the server's per-request upload limit is rejected
    // with HTTP 413 "Request Entity Too Large". Archiving uploads the
    // deployment in smaller chunks, which stays under that limit.
    const isEntityTooLarge = /entity too large|payload too large/i.test(
      error.message
    );
    // An uploaded file is over the plan's per-file limit. An archive uploads
    // it in parts that fit. Deployment creation reports its own
    // `size_limit_exceeded`, which is not a `DeploymentError`.
    const isFileSizeLimit =
      error instanceof DeploymentError && error.code === 'size_limit_exceeded';

    if (
      isUploadRateLimit ||
      isTooManyFilesLimit ||
      isEntityTooLarge ||
      isFileSizeLimit
    ) {
      return new UploadErrorMissingArchive(
        `${error.message}\n${archiveSuggestionText}`
      );
    }
  }
}
