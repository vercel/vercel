import {
  NowBuildError,
  type Schedule,
  type VercelJsonSchedule,
  isServiceSchedule,
  toScheduleRecord,
} from '@vercel/build-utils';
import type { StaticScheduleInput } from '@vercel-internals/local-schedules';
import output from '../../output-manager';
import { validateConfig } from '../validate-config';
import type { DevFunctionRegistry } from './function-registry';
import { dev } from './diagnostics';

export function collectStaticSchedules(
  authored: readonly VercelJsonSchedule[],
  registry: DevFunctionRegistry
): StaticScheduleInput[] {
  // Schedules with an entrypoint run as services, which vercel dev doesn't
  // build. The rest of the project still runs.
  const services = authored.filter(isServiceSchedule);
  if (services.length > 0) {
    output.warn(
      `vercel dev doesn't run schedules that run as services: ${services
        .map(({ name }) => `"${name}"`)
        .join(', ')}. They run once deployed.`
    );
  }
  const schedules = [
    ...authored.filter(
      (schedule): schedule is Schedule => !isServiceSchedule(schedule)
    ),
    ...registry.schedules,
  ];
  // Validate the combined snapshot, including the BOA count limit. A name
  // defined twice is left to the schedule broker, which rejects it.
  const error = validateConfig({ schedules: toScheduleRecord(schedules) });
  if (error) throw error;
  // The authored schema accepts entrypoints, but native BOA must be resolved.
  for (const schedule of registry.schedules) {
    if ('entrypoint' in schedule) {
      throw new NowBuildError({
        code: 'DEV_SCHEDULE_MANIFEST_ENTRYPOINT',
        message: `Native schedule "${schedule.name}" has an unresolved entrypoint. The builder's getDevManifest must return a Build Output API function or topic instead.`,
      });
    }
  }
  // Provider/source ordering is not a definition change.
  schedules.sort((a, b) => a.name.localeCompare(b.name));

  return schedules.map(schedule => {
    const { name, timezone, jitter } = schedule;
    if ('function' in schedule) {
      if (schedule.service !== undefined) {
        throw new NowBuildError({
          code: 'DEV_SCHEDULE_SERVICE_FUNCTION_UNSUPPORTED',
          message: `Schedule "${name}" targets function "${schedule.function}" in service "${schedule.service}", which vercel dev does not support yet. Service-hosted schedule targets run once deployed.`,
        });
      }
      const fn = registry.functions.get(schedule.function);
      if (!fn) {
        throw dev.DEV_SCHEDULE_FUNCTION_MISSING({
          name,
          outputPath: schedule.function,
        });
      }
      if (
        fn.experimentalTriggers?.length !== 1 ||
        fn.experimentalTriggers[0]?.type !== 'schedule/v1beta'
      ) {
        throw dev.DEV_SCHEDULE_FUNCTION_TRIGGER({
          name,
          outputPath: schedule.function,
        });
      }
    }
    return {
      name,
      expression: { type: 'cron', cron: schedule.schedule },
      jitter,
      timezone,
      target:
        'function' in schedule
          ? { type: 'function', function: schedule.function }
          : 'path' in schedule
            ? {
                type: 'path',
                path: schedule.path,
                ...(schedule.requestMethod !== undefined && {
                  requestMethod: schedule.requestMethod,
                }),
              }
            : { type: 'queue', topic: schedule.topic },
    };
  });
}
