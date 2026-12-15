import { createHash } from 'crypto';
import type {
  Schedule,
  ScheduleDefinition,
  Schedules,
  ServiceBinding,
} from './types';

/**
 * A `vercel.json` schedule without its name, which is its key in `schedules`.
 * `entrypoint` schedules are built as services before Build Output.
 */
export type VercelJsonScheduleDefinition =
  | ScheduleDefinition
  | (Pick<ScheduleDefinition, 'schedule' | 'timezone' | 'jitter'> & {
      /** Dockerfile or Containerfile that builds the command's image. */
      entrypoint: string;
      /** Command to run for each firing. */
      run: string[];
      /** Directory of the schedule's service; `entrypoint` is relative to it. */
      root: string;
      /** Bindings to services in the same deployment. */
      bindings?: Array<Required<ServiceBinding>>;
      /**
       * When `true`, also pushes this schedule's Dockerfile image to Vercel
       * Container Registry when the deployment uses a Build Output OCI layout.
       * Overrides the top-level `publishContainerImages`.
       */
      publishContainerImages?: boolean;
    })
  | (Pick<ScheduleDefinition, 'schedule' | 'timezone' | 'jitter'> & {
      /** Prebuilt Vercel Container Registry image to run the command in. */
      image: string;
      /** Command to run for each firing. */
      run: string[];
      /** Bindings to services in the same deployment. */
      bindings?: Array<Required<ServiceBinding>>;
    })
  | {
      /**
       * With `python`, a module whose `@schedule` handlers set the cron,
       * timezone and jitter of the schedules it creates, like `jobs.tasks`.
       * With `node`, a JavaScript or TypeScript file, like `cleanup.ts`, or a
       * pattern of them, like `*.ts`, whose `export const config` sets them.
       */
      entrypoint: string;
      runtime: 'python' | 'node';
      /** Directory of the schedule's service; `entrypoint` is relative to it. */
      root: string;
      /** Bindings to services in the same deployment. */
      bindings?: Array<Required<ServiceBinding>>;
    };

/**
 * Whether a `vercel.json` schedule runs as a service: it has an `entrypoint`,
 * an `image`, or a `run`. The build turns it into the service's Build Output
 * schedules.
 */
export function isServiceSchedule<T extends VercelJsonScheduleDefinition>(
  schedule: T
): schedule is Exclude<T, ScheduleDefinition> {
  return 'entrypoint' in schedule || 'image' in schedule || 'run' in schedule;
}

/** `vercel.json#schedules`: schedules keyed by name. */
export type VercelJsonSchedules = Record<string, VercelJsonScheduleDefinition>;

/** A `vercel.json` schedule with its name. */
export type VercelJsonSchedule = {
  name: string;
} & VercelJsonScheduleDefinition;

/** The schedules in `schedules` with their names, in key order. */
export function getNamedSchedules(schedules: Schedules | undefined): Schedule[];
export function getNamedSchedules(
  schedules: VercelJsonSchedules | undefined
): VercelJsonSchedule[];
export function getNamedSchedules(
  schedules: Record<string, object> | undefined
): ({ name: string } & object)[] {
  return Object.entries(schedules ?? {}).map(([name, schedule]) => ({
    name,
    ...schedule,
  }));
}

// The names the Schedules API accepts.
const SCHEDULE_NAME_RE = /^[0-9A-Za-z][0-9A-Za-z._-]*$/;
const MAX_SCHEDULE_NAME_LENGTH = 256;

/**
 * The name `<service>.<name>` that a schedule a service's build declares is
 * deployed as. `error` says why the Schedules API would reject it.
 */
export function getServiceScheduleName(
  service: string,
  name: string
): { deployedName: string; error?: string } {
  const deployedName = `${service}.${name}`;
  if (
    deployedName.length <= MAX_SCHEDULE_NAME_LENGTH &&
    SCHEDULE_NAME_RE.test(deployedName)
  ) {
    return { deployedName };
  }
  return {
    deployedName,
    error: `the schedule name "${deployedName}" is invalid. Names can have at most ${MAX_SCHEDULE_NAME_LENGTH} characters, and contain only letters, numbers, ".", "_" and "-".`,
  };
}

/**
 * Function that serves the schedules of a schedule service that set no
 * function settings. The scheduler requests it by this path, which the
 * runtime logs show.
 */
export const SCHEDULES_FUNCTION_PATH = 'schedules';

/** A function of a schedule service, and the settings its schedules share. */
export interface ScheduleFunctionSettings {
  path: string;
  /** In seconds. */
  maxDuration?: number;
  regions?: string[];
}

// Schedule declarations only check that a region is a string; the deployment
// checks the ID. A name is made only from IDs of this shape, such as `fra1`.
const REGION_ID_RE = /^[a-z]{3}[0-9]$/;
const MAX_FUNCTION_NAME_LENGTH = 64;

/** In the largest unit that divides it, so each value has one spelling. */
function formatMaxDuration(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/**
 * Schedules with exactly the same function settings share a function, named
 * after the settings it sets: `schedules`, `schedules-fra1`, `schedules-15m`,
 * `schedules-fra1-iad1-90s`. A name stays the same when schedules are added or
 * removed. Settings that can't form a name use a hash of them instead.
 */
export function getScheduleFunction(
  maxDuration: number | null,
  regions: string[] | null
): ScheduleFunctionSettings {
  // The order of `regions` doesn't change where a function runs.
  const sortedRegions = regions && [...new Set(regions)].sort();
  const parts = [
    ...(sortedRegions ?? []),
    ...(maxDuration === null ? [] : [formatMaxDuration(maxDuration)]),
  ];
  let path = [SCHEDULES_FUNCTION_PATH, ...parts].join('-');
  if (
    !(sortedRegions ?? []).every(region => REGION_ID_RE.test(region)) ||
    path.length > MAX_FUNCTION_NAME_LENGTH
  ) {
    const hash = createHash('sha256')
      .update(JSON.stringify([maxDuration, sortedRegions]))
      .digest('hex')
      .slice(0, 8);
    path = `${SCHEDULES_FUNCTION_PATH}-${hash}`;
  }
  return {
    path,
    ...(maxDuration !== null && { maxDuration }),
    ...(sortedRegions !== null && { regions: sortedRegions }),
  };
}

/** Named schedules keyed by name, for `schedules` in Build Output. */
export function toScheduleRecord(schedules: readonly Schedule[]): Schedules;
export function toScheduleRecord(
  schedules: readonly VercelJsonSchedule[]
): VercelJsonSchedules;
export function toScheduleRecord(
  schedules: readonly ({ name: string } & object)[]
): Record<string, object> {
  return Object.fromEntries(
    schedules.map(({ name, ...schedule }) => [name, schedule])
  );
}
