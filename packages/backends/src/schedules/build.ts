import { dirname, join, posix, resolve } from 'node:path';
import {
  getLambdaOptionsFromFunction,
  getScheduleFunction,
  getServiceScheduleName,
  isBunVersion,
  NodejsLambda,
  NowBuildError,
  type BuildOptions,
  type BuildResultV2Typical,
  type Files,
  type ScheduleDefinition,
  type ScheduleFunctionSettings,
  type Span,
} from '@vercel/build-utils';
import { getConfig } from '@vercel/static-config';
import { rolldown } from '../rolldown/index.js';
import { nft } from '../rolldown/nft.js';
import { findNearestTsconfig, typescript } from '../typescript.js';
import type { downloadInstallAndBundle } from '../utils.js';
import { applyScheduleDispatch, SCHEDULE_HANDLER_TYPE } from './dispatch.js';

/**
 * The `config` export of a schedule entrypoint. The deployment validates the
 * schedule's cron, timezone and jitter.
 */
const ScheduleConfigSchema = {
  type: 'object',
  properties: {
    schedule: { type: 'string' },
    /** Replaces the file name in `<service>.<name>`. */
    name: { type: 'string', minLength: 1 },
    timezone: { type: 'string' },
    /** In minutes. */
    jitter: { type: 'integer' },
    /** In seconds. */
    maxDuration: { type: 'number' },
    regions: { type: 'array', items: { type: 'string' }, minItems: 1 },
  },
  required: ['schedule'],
} as const;

const SCHEDULE_CONFIG_KEYS = Object.keys(ScheduleConfigSchema.properties);

interface ScheduleConfig {
  schedule: string;
  name?: string;
  timezone?: string;
  jitter?: number;
  maxDuration?: number;
  regions?: string[];
}

// `getConfig` validates against the schema. Its typed schema overload
// exceeds TypeScript's instantiation depth for this schema.
const getScheduleConfig = getConfig as unknown as (
  project: null,
  sourcePath: string,
  schema: typeof ScheduleConfigSchema
) => ScheduleConfig | null;

/**
 * Fail the app build when it picks a schedule's own file by its name, such
 * as a schedule on `server.ts` at root `.`, which the Node preset detects.
 * The app would serve the schedule's default export at a public URL. This
 * catches the accidental name match only: a project can still serve the
 * file through another one that imports or links to it.
 */
export function rejectScheduleEntrypointAsApp(
  { meta, workPath }: Pick<BuildOptions, 'meta' | 'workPath'>,
  entrypoint: string
): void {
  // A project with an app build declares no `services`, so
  // `servicesContext` lists only schedule services.
  const context = meta?.servicesContext;
  if (!context) return;
  const file = resolve(workPath, entrypoint);
  const schedule = context.services.find(
    service =>
      service.entrypoint !== undefined &&
      resolve(context.projectRoot, service.root, service.entrypoint) === file
  );
  if (!schedule) return;
  throw new NowBuildError({
    code: 'APP_ENTRYPOINT_IS_SCHEDULE',
    message: `The app's entrypoint "${entrypoint}" is the entrypoint of schedule "${schedule.name}", so the app would serve the schedule's default export at a public URL. Rename the schedule's file. If the project has no app, set its Framework Preset to Other.`,
  });
}

/** The schedule that one file of a schedule service declares. */
interface FileSchedule {
  /** Relative to the service's root. */
  file: string;
  /** `<service>.<name>`. */
  deployedName: string;
  config: ScheduleConfig;
}

type BundledSchedule = FileSchedule & { handler: string };
type ScheduleFunction = ScheduleFunctionSettings & {
  handlers: Record<string, string>;
};
type NodeVersion = Awaited<
  ReturnType<typeof downloadInstallAndBundle>
>['nodeVersion'];

function scheduleError(service: string, message: string): NowBuildError {
  return new NowBuildError({
    code: 'NODE_INVALID_SCHEDULE',
    message: `Can't build schedule "${service}": ${message}`,
  });
}

function readFileSchedule(
  workPath: string,
  service: string,
  file: string
): FileSchedule {
  let config: ScheduleConfig | null;
  try {
    config = getScheduleConfig(
      null,
      join(workPath, file),
      ScheduleConfigSchema
    );
  } catch (err) {
    throw scheduleError(
      service,
      `the \`config\` export of "${file}" is invalid: ${
        err instanceof Error ? err.message : String(err)
      }. It must be an object literal.`
    );
  }
  if (!config) {
    throw scheduleError(
      service,
      `"${file}" must declare its schedule with \`export const config = { schedule: '0 3 * * *' }\`.`
    );
  }
  const unsupported = Object.keys(config).find(
    key => !SCHEDULE_CONFIG_KEYS.includes(key)
  );
  if (unsupported) {
    const keys = SCHEDULE_CONFIG_KEYS.map(key => `\`${key}\``);
    throw scheduleError(
      service,
      `\`config.${unsupported}\` in "${file}" isn't supported. A schedule's \`config\` can set ${keys
        .slice(0, -1)
        .join(', ')} and ${keys[keys.length - 1]}.`
    );
  }
  const name = config.name ?? posix.basename(file, posix.extname(file));
  const { deployedName, error } = getServiceScheduleName(service, name);
  if (error) {
    throw scheduleError(
      service,
      `${error} ${
        config.name === undefined
          ? `Rename "${file}", or set \`config.name\`.`
          : `Change \`config.name\` in "${file}".`
      }`
    );
  }
  return { file, deployedName, config };
}

/**
 * Build the JavaScript or TypeScript schedules of a service: one schedule for
 * each file its entrypoint names, which the file's `export const config`
 * declares. A schedule takes the file's name, or `config.name`, and is
 * deployed as `<service>.<name>`. Schedules with the same `maxDuration` and
 * `regions` share a function, named after them.
 */
export async function buildSchedule(
  args: BuildOptions,
  { nodeVersion }: Awaited<ReturnType<typeof downloadInstallAndBundle>>,
  span: Span
): Promise<BuildResultV2Typical> {
  const files = args.config.schedulesEntrypoint!.files;
  const service = args.service?.name;
  if (!service) {
    throw new Error('A Node.js schedule builds as a service');
  }

  const entries = readFileSchedules(args.workPath, service, files);
  const bundle = await bundleSchedules(args, service, entries, span);
  await traceAndTypecheckSchedules(args, service, bundle, nodeVersion, span);
  const { schedules, functions } = groupSchedulesByFunction(bundle.entries);
  const output = await createScheduleLambdas(
    args,
    files[0],
    nodeVersion,
    bundle.files,
    functions
  );
  return { output, schedules };
}

function readFileSchedules(workPath: string, service: string, files: string[]) {
  const entries = files.map(file => readFileSchedule(workPath, service, file));
  const fileByName = new Map<string, string>();
  for (const { file, deployedName } of entries) {
    const other = fileByName.get(deployedName);
    if (other) {
      throw scheduleError(
        service,
        `"${other}" and "${file}" both declare the schedule "${deployedName}". Set a different \`config.name\` in one of them.`
      );
    }
    fileByName.set(deployedName, file);
  }

  return entries;
}

async function bundleSchedules(
  args: BuildOptions,
  service: string,
  entries: FileSchedule[],
  span: Span
) {
  const files = entries.map(({ file }) => file);
  const bundle = await rolldown({
    ...args,
    entrypoint: files[0],
    entrypoints: files,
    span,
    // A schedule may have no package.json. Node.js treats a `.js` file
    // without one as CommonJS.
    defaultFormat: 'cjs',
  });
  const bundledEntries = entries.map((schedule): BundledSchedule => {
    const { file } = schedule;
    const entry = bundle.entries[file];
    if (!entry) {
      throw new Error(`Unable to resolve the bundle of "${file}"`);
    }
    // `export const config` makes the entrypoint an ES module, so rolldown
    // lists all of its exports.
    if (!entry.exports.includes('default')) {
      throw scheduleError(
        service,
        `"${file}" has no default export. Export the function that runs each firing, such as \`export default async function () {}\`.`
      );
    }
    return { ...schedule, handler: entry.handler };
  });
  return {
    files: bundle.files,
    localBuildFiles: bundle.localBuildFiles,
    entries: bundledEntries,
  };
}

async function traceAndTypecheckSchedules(
  args: BuildOptions,
  service: string,
  bundle: Awaited<ReturnType<typeof bundleSchedules>>,
  nodeVersion: NodeVersion,
  span: Span
) {
  const { workPath } = args;
  // Files with the same nearest tsconfig.json are checked in one program.
  const filesByTsconfig = new Map<string | undefined, string[]>();
  for (const { file } of bundle.entries) {
    const tsconfig = findNearestTsconfig(dirname(join(workPath, file)));
    const entrypoints = filesByTsconfig.get(tsconfig);
    if (entrypoints) {
      entrypoints.push(file);
    } else {
      filesByTsconfig.set(tsconfig, [file]);
    }
  }
  const typecheck = Promise.all(
    [...filesByTsconfig.values()].map(entrypoints =>
      typescript({
        entrypoint: entrypoints[0],
        entrypoints,
        workPath,
        span,
        nodeVersionMajor: nodeVersion.major,
        defaultExport: SCHEDULE_HANDLER_TYPE,
      })
    )
  );
  await nft({
    ...args,
    localBuildFiles: bundle.localBuildFiles,
    files: bundle.files,
    ignoreNodeModules: false,
    ignore: args.config.excludeFiles,
    conditions: isBunVersion(nodeVersion) ? ['bun', 'node'] : undefined,
    traceFiles: true,
    span,
  });
  const defaultExportError = (await typecheck).find(
    result => result?.defaultExportError
  )?.defaultExportError;
  if (defaultExportError) {
    throw scheduleError(
      service,
      `each firing calls the default export of "${defaultExportError.entrypoint}" with one argument, the schedule's metadata, and its type doesn't accept that.\n${defaultExportError.message}`
    );
  }
}

function groupSchedulesByFunction(entries: BundledSchedule[]) {
  const functions = new Map<string, ScheduleFunction>();
  const schedules: Record<string, ScheduleDefinition> = {};
  for (const { handler, deployedName, config } of entries) {
    const settings = getScheduleFunction(
      config.maxDuration ?? null,
      config.regions ?? null
    );
    const fn = functions.get(settings.path) ?? { ...settings, handlers: {} };
    fn.handlers[deployedName] = handler;
    functions.set(fn.path, fn);
    schedules[deployedName] = {
      schedule: config.schedule,
      ...(config.timezone !== undefined && { timezone: config.timezone }),
      ...(config.jitter !== undefined && { jitter: config.jitter }),
      function: fn.path,
    };
  }
  return { schedules, functions };
}

async function createScheduleLambdas(
  args: BuildOptions,
  sourceFile: string,
  nodeVersion: NodeVersion,
  files: Files,
  functions: Map<string, ScheduleFunction>
) {
  const lambdaOptions = await getLambdaOptionsFromFunction({
    sourceFile,
    config: args.config,
    isScheduleEntrypoint: true,
  });
  const output: BuildResultV2Typical['output'] = {};
  for (const fn of functions.values()) {
    // Every function carries all the bundled entrypoints, and its entry
    // loads only its own.
    const dispatch = await applyScheduleDispatch({
      files,
      handlers: fn.handlers,
      workPath: args.workPath,
    });
    output[fn.path] = new NodejsLambda({
      runtime: nodeVersion.runtime,
      handler: dispatch.handler,
      files: dispatch.files,
      shouldAddHelpers: false,
      shouldAddSourcemapSupport: true,
      awsLambdaHandler: '',
      ...lambdaOptions,
      ...(fn.maxDuration !== undefined && { maxDuration: fn.maxDuration }),
      ...(fn.regions !== undefined && { regions: fn.regions }),
      shouldDisableAutomaticFetchInstrumentation:
        process.env.VERCEL_TRACING_DISABLE_AUTOMATIC_FETCH_INSTRUMENTATION ===
        '1',
    });
  }
  return output;
}
