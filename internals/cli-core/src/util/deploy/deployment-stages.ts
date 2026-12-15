import type { Deployment } from '@vercel-internals/types';

/** The stages of a deployment, in order. */
export type StageName = 'uploading' | 'queued' | 'building' | 'aliasing';

/** A stage that ended, and how long it took. */
export interface Stage {
  name: StageName;
  durationMs: number;
}

const LABELS: Record<StageName, string> = {
  uploading: 'Uploading…',
  queued: 'Queued…',
  building: 'Building…',
  aliasing: 'Aliasing…',
};

/**
 * The stage of a deployment in this state. A ready deployment waits for its
 * aliases. A failed, canceled or blocked deployment has no stage.
 */
export function stageOf(
  readyState: Deployment['readyState']
): StageName | undefined {
  switch (readyState) {
    case 'QUEUED':
    case 'INITIALIZING':
      return 'queued';
    case 'BUILDING':
      return 'building';
    case 'READY':
      return 'aliasing';
    default:
      return undefined;
  }
}

/** The line for the start of a stage: `Building… (queued 2.1s)`. */
export function formatStageLine(name: StageName, previous?: Stage): string {
  const note = previous
    ? ` (${previous.name} ${(previous.durationMs / 1000).toFixed(1)}s)`
    : '';
  return `${LABELS[name]}${note}`;
}

/**
 * Records the stages that a command sees, with the CLI clock. `start` ends
 * the stage before it. `finish` ends the last stage and returns the stages
 * that ended, in order.
 */
export function createStageRecorder(
  options: {
    now?: () => number;
    onStart?: (name: StageName, previous?: Stage) => void;
  } = {}
) {
  const now = options.now ?? Date.now;
  const ended: Stage[] = [];
  let current: { name: StageName; startedAt: number } | undefined;

  function end(): Stage | undefined {
    if (!current) return undefined;
    const stage = { name: current.name, durationMs: now() - current.startedAt };
    ended.push(stage);
    current = undefined;
    return stage;
  }

  return {
    start(name: StageName): void {
      if (current?.name === name) return;
      const previous = end();
      current = { name, startedAt: now() };
      options.onStart?.(name, previous);
    },
    finish(): Stage[] {
      end();
      return ended;
    },
  };
}

/**
 * The `queued` and `building` stages of a ready deployment, from the times of
 * the API. The API gives `createdAt` as `buildingAt` for a deployment with no
 * build, so only `createdAt < buildingAt < ready` proves the two durations.
 */
export function stagesFromDeployment(
  deployment: Partial<
    Pick<Deployment, 'readyState' | 'createdAt' | 'buildingAt' | 'ready'>
  >
): Stage[] {
  const { createdAt = NaN, buildingAt = NaN, ready = NaN } = deployment;
  if (
    deployment.readyState !== 'READY' ||
    !(createdAt < buildingAt && buildingAt < ready)
  ) {
    return [];
  }
  return [
    { name: 'queued', durationMs: buildingAt - createdAt },
    { name: 'building', durationMs: ready - buildingAt },
  ];
}
