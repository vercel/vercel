import type { TraceEvent } from '@vercel/build-utils';
import { randomUUID } from 'node:crypto';

type Phase =
  | 'module_init'
  | 'arguments'
  | 'local_config'
  | 'global_config'
  | 'credentials'
  | 'telemetry'
  | 'agent_detection'
  | 'cli_setup'
  | 'client'
  | 'deploy_question'
  | 'routing'
  | 'scope'
  | 'command_load'
  | 'dispatch';

interface StartupTimings {
  marks: {
    phase:
      | Phase
      | 'compile_cache'
      | 'launcher'
      | 'native_download'
      | 'dependencies';
    timestamp: number;
  }[];
}

function timings(): StartupTimings | undefined {
  return Reflect.get(globalThis, Symbol.for('vercel.cli.startup-timings'));
}

export function markStartup(phase: Phase) {
  timings()?.marks.push({
    phase,
    timestamp: Number(process.hrtime.bigint() / BigInt(1000)),
  });
}

/** Named startup operations under one expandable initialization span. */
export function startupEvents(command: TraceEvent): TraceEvent[] {
  const marks = timings()?.marks.filter(
    mark => mark.timestamp <= command.timestamp
  );
  if (!marks?.length || !command.parentId) return [];
  const group: TraceEvent = {
    id: randomUUID(),
    parentId: command.parentId,
    name: 'vc.cli.startup',
    timestamp: marks[0].timestamp,
    startTime:
      command.startTime +
      Math.floor((marks[0].timestamp - command.timestamp) / 1000),
    duration: command.timestamp - marks[0].timestamp,
    tags: {},
  };
  return [
    group,
    ...marks.map((mark, index) => ({
      id: randomUUID(),
      parentId: group.id,
      name: `vc.cli.startup.${mark.phase}`,
      timestamp: mark.timestamp,
      startTime:
        command.startTime +
        Math.floor((mark.timestamp - command.timestamp) / 1000),
      duration:
        (marks[index + 1]?.timestamp ?? command.timestamp) - mark.timestamp,
      tags: {},
    })),
  ];
}
