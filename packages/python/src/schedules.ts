import {
  getScheduleFunction,
  getServiceScheduleName,
  NowBuildError,
  type ScheduleFunctionSettings,
  type Schedules,
} from '@vercel/build-utils';
import type { UvRunner } from './uv';

/**
 * Generated module that serves a function's schedules. Each function has its
 * own files, so they can all use this path.
 */
export const GENERATED_SCHEDULE_HANDLER_PATH =
  '_vc_schedule_handlers/schedules.py';

/** A function of a Python schedule's service and the schedules it serves. */
export interface ScheduleFunction extends ScheduleFunctionSettings {
  /** `@schedule` names, without the service's prefix. */
  schedules: string[];
}

/**
 * Source for the generated module. Importing the schedule module registers
 * its schedules; the function serves each of `schedules` as
 * `<service>.<schedule name>`.
 */
export function createScheduleHandlerModule({
  moduleName,
  service,
  schedules,
}: {
  moduleName: string;
  service: string;
  schedules: string[];
}): string {
  return [
    'import importlib',
    '',
    'from vercel_runtime.schedules import create_schedule_service_app',
    '',
    `importlib.import_module(${JSON.stringify(moduleName)})`,
    `app = create_schedule_service_app(${JSON.stringify(service)}, ${JSON.stringify(schedules)})`,
    '',
  ].join('\n');
}

/**
 * Python script that imports a schedule module and prints the schedules it
 * registered as JSON.
 */
function createScheduleIntrospectionScript(moduleName: string): string {
  return [
    'import importlib, json, os',
    // Everything else written to stdout, including by C extensions,
    // subprocesses and atexit handlers, goes to stderr, so stdout has only
    // the schedules.
    "out = os.fdopen(os.dup(1), 'w')",
    'os.dup2(2, 1)',
    `importlib.import_module(${JSON.stringify(moduleName)})`,
    'from vercel.schedules import get_registered_schedules',
    'json.dump([',
    '    {',
    "        'name': s.name,",
    "        'cron': str(s.cron),",
    "        'timezone': s.timezone,",
    "        'jitter': None if s.jitter is None else int(s.jitter.total_seconds() // 60),",
    "        'max_duration': None if s.max_duration is None else int(s.max_duration.total_seconds()),",
    "        'regions': None if s.regions is None else list(s.regions),",
    '    }',
    '    for s in get_registered_schedules()',
    '], out)',
    'out.close()',
  ].join('\n');
}

interface IntrospectedSchedule {
  name: string;
  cron: string;
  timezone: string | null;
  jitter: number | null;
  max_duration: number | null;
  regions: string[] | null;
}

function parseIntrospectedSchedules(
  stdout: string
): IntrospectedSchedule[] | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    return Array.isArray(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function scheduleError(service: string, message: string): NowBuildError {
  return new NowBuildError({
    code: 'PYTHON_INVALID_SCHEDULE',
    message: `Can't build schedule "${service}": ${message}`,
  });
}

/**
 * Import the module of a Python schedule and return the schedules it
 * declares with `@schedule`, named `<service>.<schedule name>`, and the
 * functions that serve them.
 */
export async function introspectSchedules({
  moduleName,
  service,
  uv,
  venvPath,
  projectDir,
}: {
  moduleName: string;
  service: string;
  uv: UvRunner;
  venvPath: string;
  projectDir: string;
}): Promise<{ schedules: Schedules; functions: ScheduleFunction[] }> {
  let stdout: string;
  try {
    ({ stdout } = await uv.run({
      venvPath,
      projectDir,
      args: ['python', '-c', createScheduleIntrospectionScript(moduleName)],
      // Modules read these at import time on a deployment, as for queue
      // introspection.
      env: {
        VERCEL: '1',
        VERCEL_REGION: process.env.VERCEL_REGION || 'iad1',
        VERCEL_DEPLOYMENT_ID:
          process.env.VERCEL_DEPLOYMENT_ID || 'dpl_introspection',
      },
    }));
  } catch (err) {
    const traceback = (err as { stderr?: string } | undefined)?.stderr?.trim();
    const exception = traceback?.split('\n').at(-1)?.trim();
    if (traceback && exception) {
      console.error(traceback);
      throw scheduleError(
        service,
        `importing module "${moduleName}" raised ${exception}. Its traceback is above.`
      );
    }
    const message = err instanceof Error ? err.message : String(err);
    throw scheduleError(
      service,
      `importing module "${moduleName}" failed. It must import, and declare its schedules with \`@schedule\` from "vercel-schedules": ${message}`
    );
  }

  const introspected = parseIntrospectedSchedules(stdout);
  if (!introspected) {
    throw scheduleError(
      service,
      `could not read the schedules of module "${moduleName}": introspection did not return a JSON array`
    );
  }
  if (introspected.length === 0) {
    throw scheduleError(
      service,
      `module "${moduleName}" declares no schedules. Declare them with \`@schedule\` from "vercel-schedules".`
    );
  }

  const schedules: Schedules = {};
  const functions = new Map<string, ScheduleFunction>();
  for (const {
    name,
    cron,
    timezone,
    jitter,
    max_duration: maxDuration = null,
    regions = null,
  } of introspected) {
    const { deployedName, error } = getServiceScheduleName(service, name);
    if (error) {
      throw scheduleError(
        service,
        `${error} Shorten the \`@schedule\` name "${name}".`
      );
    }
    const target = getScheduleFunction(maxDuration, regions);
    const fn = functions.get(target.path) ?? { ...target, schedules: [] };
    fn.schedules.push(name);
    functions.set(fn.path, fn);
    schedules[deployedName] = {
      schedule: cron,
      ...(timezone !== null && { timezone }),
      ...(jitter !== null && { jitter }),
      function: fn.path,
    };
  }
  return { schedules, functions: [...functions.values()] };
}
