import { existsSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { isAbsolute, join, posix } from 'node:path';
import minimatch from 'minimatch';
import {
  type BuilderFunctions,
  type ExperimentalServiceV2,
  type Schedule,
  type VercelJsonSchedule,
  NowBuildError,
  glob,
  isServiceSchedule,
} from '@vercel/build-utils';
import {
  LocalFileSystemDetector,
  resolveConfiguredServiceV2,
} from '@vercel/fs-detectors';
import {
  parsePythonScheduleModule,
  stripTrailingSlash,
} from '@vercel-internals/runtimes/entrypoint';
import { isOutside } from './is-outside';

type ScheduleKind = 'command' | 'python' | 'node';

// A Node.js schedule `entrypoint` with any of these is a pattern of files.
const PATTERN_RE = /[*?[{]/;
const DECLARATION_FILE_RE = /\.d\.[cm]?ts$/;

// `@types/minimatch@3` omits `minimatch.braceExpand` from its declarations.
const braceExpand = (pattern: string): string[] =>
  (
    minimatch as typeof minimatch & {
      braceExpand: (pattern: string) => string[];
    }
  ).braceExpand(pattern);

const EXPERIMENTS = {
  python: {
    runtime: 'Python',
    env: 'VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES',
    code: 'PYTHON_SCHEDULES_NOT_ENABLED',
  },
  node: {
    runtime: 'Node.js',
    env: 'VERCEL_EXPERIMENTAL_NODE_SCHEDULES',
    code: 'NODE_SCHEDULES_NOT_ENABLED',
  },
};

const FUNCTIONS_HINTS: Record<ScheduleKind, string> = {
  command:
    "Dockerfile, but schedules run as services and don't use top-level `functions`. Remove it. Per-schedule settings such as `maxDuration` and `regions` aren't available yet.",
  python:
    "module, but schedules run as services and don't use top-level `functions`. Remove it, and set `max_duration` and `regions` on `@schedule` instead.",
  node: "entrypoint, but schedules run as services and don't use top-level `functions`. Remove it, and set `maxDuration` and `regions` in its `export const config` instead.",
};

export interface ScheduleServicePlan {
  services: ExperimentalServiceV2[];
  /**
   * Build Output targets of command schedules. The schedules of Python and
   * Node.js schedules come from their service's build.
   */
  targets: Map<string, Schedule>;
  /** The services' entrypoint files, which no other builder may claim. */
  sourceFiles: string[];
  /**
   * Each entrypoint file of each service, relative to the service's root.
   * Static publishing must not publish them.
   */
  entrypoints: Array<{ name: string; root: string; entrypoint: string }>;
}

/**
 * Each schedule with an `entrypoint` runs as a service of the same name, with
 * the schedule's `root` and `entrypoint`, independent of the app runtime. A
 * command schedule's entrypoint is a Dockerfile, a Python schedule's is a
 * module, and a Node.js schedule's is a JavaScript or TypeScript file or a
 * pattern of them.
 */
export async function planScheduleServices({
  schedules,
  workPath,
  repoRootPath = workPath,
  files,
  functions = {},
}: {
  schedules: readonly VercelJsonSchedule[];
  workPath: string;
  /**
   * Like a daemon's, a schedule `root` can point above `workPath` up to here,
   * such as `../..` in a monorepo.
   */
  repoRootPath?: string;
  files: readonly string[];
  /** The project's top-level `functions`. */
  functions?: BuilderFunctions;
}): Promise<ScheduleServicePlan> {
  const services: ExperimentalServiceV2[] = [];
  const targets = new Map<string, Schedule>();
  const sourceFiles: string[] = [];
  const entrypoints: ScheduleServicePlan['entrypoints'] = [];
  const fs = new LocalFileSystemDetector(workPath);
  const projectRoot = await realpath(workPath);
  const repoRoot = await realpath(repoRootPath);
  for (const schedule of schedules) {
    if (!isServiceSchedule(schedule)) continue;
    const { name } = schedule;
    const invalid = (message: string) =>
      new NowBuildError({
        code: 'INVALID_SCHEDULE_SERVICE',
        message: `Can't build schedule "${name}": ${message}`,
      });
    if ('image' in schedule) {
      const { service, error } = await resolveConfiguredServiceV2(
        name,
        { image: schedule.image, runtime: 'container' },
        fs
      );
      if (!service) throw invalid(error!.message);
      // Service functions use service-level config, so projects without
      // `services` don't apply top-level patterns over the schedule trigger.
      service.functions = {};
      if (schedule.bindings) {
        service.bindings = schedule.bindings;
      }
      const { run, image: _image, bindings: _bindings, ...rest } = schedule;
      service.builder.config = {
        ...service.builder.config,
        schedulesCommand: { command: run },
      };
      services.push(service);
      targets.set(name, {
        ...rest,
        service: name,
        // @vercel/container names a command schedule's function after its
        // service.
        function: name,
      });
      continue;
    }
    // Config validation requires the schedule name to be a free service name,
    // `root` with `entrypoint`, a Dockerfile `entrypoint` with `run`, and
    // without `run` a `runtime` that matches the entrypoint.
    const { root, entrypoint } = schedule;
    const kind: ScheduleKind = 'run' in schedule ? 'command' : schedule.runtime;
    const experiment = kind === 'command' ? undefined : EXPERIMENTS[kind];
    if (experiment && process.env[experiment.env] !== '1') {
      throw new NowBuildError({
        code: experiment.code,
        message: `Can't build schedule "${name}": ${experiment.runtime} schedules are experimental. Set the environment variable ${experiment.env}=1 to build them.`,
      });
    }
    if (isAbsolute(root)) {
      throw invalid(`\`root\` "${root}" must be a relative path.`);
    }
    // `files` only lists the project, so a root above it is checked on disk.
    // Reject roots that resolve outside the boundary before globbing them.
    const normalizedRoot = stripTrailingSlash(posix.normalize(root));
    const aboveProject =
      normalizedRoot === '..' || normalizedRoot.startsWith('../');
    const boundary = aboveProject ? repoRoot : projectRoot;
    const realRoot = await realpath(join(workPath, normalizedRoot)).catch(
      () => undefined
    );
    if (realRoot && isOutside(boundary, realRoot)) {
      throw invalid(
        aboveProject
          ? `\`root\` "${root}" is outside the repository.`
          : `\`root\` "${root}" is a symlink to a directory outside the project.`
      );
    }
    const config = {
      root,
      runtime: 'container' as const,
      entrypoint,
      ...('run' in schedule &&
      typeof schedule.publishContainerImages === 'boolean'
        ? { publishContainerImages: schedule.publishContainerImages }
        : undefined),
      // Service functions use service-level config. Without an empty config,
      // projects that declare no `services` would inherit top-level patterns
      // through the write path, which could replace the schedule trigger.
      functions: {},
    };
    const { service, error } =
      kind === 'command'
        ? await resolveConfiguredServiceV2(name, config, fs)
        : kind === 'node'
          ? await resolveNodeScheduleService(schedule, workPath, files)
          : resolvePythonScheduleService(schedule, workPath, files);
    if (!service) throw invalid(error!.message);
    // A Node.js schedule's files, relative to its root. Other schedules have
    // one entrypoint.
    const entrypointFiles =
      kind === 'node'
        ? (service.builder.config!.schedulesEntrypoint as { files: string[] })
            .files
        : [service.entrypoint!];
    const sources =
      kind === 'node'
        ? entrypointFiles.map(file =>
            service.root === '.' ? file : posix.join(service.root, file)
          )
        : [service.builder.src!];
    const notInProject = (source: string) =>
      invalid(
        `"${source}" isn't in the project files. Check \`root\` and \`entrypoint\`, and that .vercelignore doesn't exclude it.`
      );
    const missing = sources.find(source => !files.includes(source));
    if (!aboveProject && missing) throw notInProject(missing);
    // The root is the service's build context, so neither it nor the
    // entrypoints may resolve outside the project, or outside the repository
    // for a root above the project, through symlinks.
    if (!realRoot) throw notInProject(service.builder.src!);
    for (const source of sources) {
      const realSource = await realpath(join(workPath, source)).catch(() => {
        throw notInProject(source);
      });
      if (isOutside(boundary, realSource)) {
        throw invalid(
          aboveProject
            ? `"${source}" is outside the repository.`
            : `"${source}" is a symlink to a file outside the project.`
        );
      }
      // A `functions` pattern that only matches entrypoints is caught with
      // the other unused `functions` patterns, where detection can tell.
      if (Object.prototype.hasOwnProperty.call(functions, source)) {
        throw invalid(
          `\`functions["${source}"]\` names its ${FUNCTIONS_HINTS[kind]}`
        );
      }
    }
    if (schedule.bindings) {
      service.bindings = schedule.bindings;
    }
    services.push(service);
    if ('run' in schedule) {
      const {
        run,
        root: _root,
        entrypoint: _entrypoint,
        bindings: _bindings,
        publishContainerImages: _publishContainerImages,
        ...rest
      } = schedule;
      service.builder.config = {
        ...service.builder.config,
        schedulesCommand: { command: run },
      };
      targets.set(name, {
        ...rest,
        service: name,
        // @vercel/container names a command schedule's function after its
        // service.
        function: name,
      });
    }
    sourceFiles.push(...sources);
    entrypoints.push(
      ...entrypointFiles.map(entrypoint => ({
        name,
        root: service.root,
        entrypoint,
      }))
    );
  }
  return { services, targets, sourceFiles, entrypoints };
}

/** A schedule's service must not share a name with another service. */
export function rejectScheduleServiceNameConflicts(
  { services }: Pick<ScheduleServicePlan, 'services'>,
  serviceNames: Iterable<string>
): void {
  const names = new Set(serviceNames);
  const conflict = services.find(({ name }) => names.has(name));
  if (conflict) {
    throw new NowBuildError({
      code: 'SCHEDULE_SERVICE_NAME_CONFLICT',
      message: `Schedule "${conflict.name}" runs as a service of the same name, but the build also has a service named "${conflict.name}". Rename the schedule.`,
    });
  }
}

/**
 * The service of a Python schedule, which serves the `@schedule` handlers of
 * its module. The module path is relative to `root`, which Python imports
 * it from.
 */
function resolvePythonScheduleService(
  {
    name,
    root,
    entrypoint,
  }: Extract<VercelJsonSchedule, { entrypoint: string }>,
  workPath: string,
  files: readonly string[]
): { service?: ExperimentalServiceV2; error?: { message: string } } {
  const parsed = parsePythonScheduleModule(entrypoint);
  if (!parsed) {
    return {
      error: { message: `"${entrypoint}" isn't a Python module path.` },
    };
  }
  const serviceRoot = stripTrailingSlash(posix.normalize(root));
  const candidates = parsed.sourceFiles.map(file =>
    serviceRoot === '.' ? file : posix.join(serviceRoot, file)
  );
  // `files` only lists the project, so a root above it is checked on disk.
  const source = candidates.find(candidate =>
    serviceRoot === '..' || serviceRoot.startsWith('../')
      ? existsSync(join(workPath, candidate))
      : files.includes(candidate)
  );
  if (!source) {
    return {
      error: {
        message: `module "${entrypoint}" isn't in the project files. Expected ${candidates
          .map(candidate => `"${candidate}"`)
          .join(
            ' or '
          )}. Check \`root\` and \`entrypoint\`, and that .vercelignore doesn't exclude it.`,
      },
    };
  }
  return {
    service: createScheduleService({
      name,
      root: serviceRoot,
      runtime: 'python',
      entrypoint: posix.relative(serviceRoot, source),
      use: '@vercel/python',
      config: { schedulesModule: { module: parsed.moduleName } },
    }),
  };
}

/**
 * The service of a JavaScript or TypeScript schedule, which runs the default
 * export of each file its entrypoint names. The entrypoint is a file or a
 * pattern of files relative to `root`, where the service builds.
 */
async function resolveNodeScheduleService(
  {
    name,
    root,
    entrypoint,
  }: Extract<VercelJsonSchedule, { entrypoint: string }>,
  workPath: string,
  files: readonly string[]
): Promise<{ service?: ExperimentalServiceV2; error?: { message: string } }> {
  // Expand braces before normalizing so `..` or absolute paths inside `{...}`
  // cannot bypass the containment check or get mangled across commas.
  const hasBraces = entrypoint.includes('{');
  const outsideRoot = braceExpand(entrypoint).some(branch => {
    const normalized = posix.normalize(branch);
    return (
      posix.isAbsolute(normalized) ||
      normalized === '..' ||
      normalized.startsWith('../') ||
      (hasBraces && branch.split('/').includes('..'))
    );
  });
  if (outsideRoot) {
    return {
      error: {
        message: `\`entrypoint\` "${entrypoint}" must be a file inside \`root\` "${root}".`,
      },
    };
  }
  const pattern = posix.normalize(entrypoint);
  const serviceRoot = stripTrailingSlash(posix.normalize(root));
  const aboveProject = serviceRoot === '..' || serviceRoot.startsWith('../');
  const literalSource =
    serviceRoot === '.' ? pattern : posix.join(serviceRoot, pattern);
  let entrypointFiles = [pattern];
  if (PATTERN_RE.test(pattern)) {
    // A literal path that exists (such as `api/[jobs]/cleanup.ts`) stays a
    // single file instead of expanding as a glob against sibling paths.
    const isLiteralFile = aboveProject
      ? await stat(join(workPath, literalSource)).then(
          s => s.isFile(),
          () => false
        )
      : files.includes(literalSource);
    if (!isLiteralFile) {
      const prefix = serviceRoot === '.' ? '' : `${serviceRoot}/`;
      // `files` only lists the project, so a root above it is searched on disk.
      const candidates = aboveProject
        ? Object.keys(
            await glob(pattern, {
              cwd: join(workPath, serviceRoot),
              ignore: ['**/node_modules/**', '**/.git/**'],
            })
          )
        : files
            .filter(file => file.startsWith(prefix))
            .map(file => file.slice(prefix.length));
      // A leading `!` or `#` is part of a file name, as on disk.
      const matches = candidates.filter(file =>
        minimatch(file, pattern, { nonegate: true, nocomment: true })
      );
      // Declaration files have no code to run.
      entrypointFiles = matches
        .filter(file => !DECLARATION_FILE_RE.test(file))
        .sort();
      if (entrypointFiles.length === 0) {
        return {
          error: {
            message: `\`entrypoint\` "${entrypoint}" matches no files in \`root\` "${root}". Check that .vercelignore doesn't exclude them.`,
          },
        };
      }
    }
  }
  return {
    service: createScheduleService({
      name,
      root: serviceRoot,
      runtime: 'node',
      entrypoint: pattern,
      // Builds install from the directory of `src`, so it names a file: the
      // one nearest the root, whose package.json the others share.
      source: [...entrypointFiles].sort(
        (a, b) => a.split('/').length - b.split('/').length
      )[0],
      use: '@vercel/backends',
      config: { schedulesEntrypoint: { files: entrypointFiles } },
    }),
  };
}

/**
 * The service a Python or Node.js schedule builds as: `use` builds
 * `entrypoint`, which is relative to `root`, in `root`.
 */
function createScheduleService({
  name,
  root,
  runtime,
  entrypoint,
  source = entrypoint,
  use,
  config,
}: {
  name: string;
  /** Normalized, without a trailing slash. */
  root: string;
  runtime: 'node' | 'python';
  entrypoint: string;
  /** The file the build starts from, relative to `root`. */
  source?: string;
  use: string;
  config: Record<string, unknown>;
}): ExperimentalServiceV2 {
  return {
    schema: 'experimentalServicesV2',
    name,
    root,
    runtime,
    entrypoint,
    builder: {
      src: root === '.' ? source : posix.join(root, source),
      use,
      config: {
        zeroConfig: true,
        ...(root !== '.' && { workspace: root }),
        ...config,
      },
    },
    // Like a command schedule's service, so top-level patterns can't
    // replace the schedule trigger.
    functions: {},
  };
}
