import { describe, expect, it } from 'vitest';
import {
  createStageRecorder,
  formatStageLine,
  stageOf,
  stagesFromDeployment,
} from '../../../../src/util/deploy/deployment-stages';

const CREATED = 1_700_000_000_000;

describe('createStageRecorder', () => {
  it('returns the stages that ended, in order, with the durations of its clock', () => {
    let now = 0;
    const lines: string[] = [];
    const recorder = createStageRecorder({
      now: () => now,
      onStart: (name, previous) => lines.push(formatStageLine(name, previous)),
    });

    recorder.start('uploading');
    now = 1_200;
    recorder.start('queued');
    now = 3_300;
    recorder.start('building');
    now = 9_000;
    // The stage in progress does not start again.
    recorder.start('building');
    now = 39_700;
    recorder.start('aliasing');
    now = 40_600;

    expect(recorder.finish()).toEqual([
      { name: 'uploading', durationMs: 1_200 },
      { name: 'queued', durationMs: 2_100 },
      { name: 'building', durationMs: 36_400 },
      { name: 'aliasing', durationMs: 900 },
    ]);
    expect(lines).toEqual([
      'Uploading…',
      'Queued… (uploading 1.2s)',
      'Building… (queued 2.1s)',
      'Aliasing… (building 36.4s)',
    ]);
  });

  it('returns no stage when none started', () => {
    expect(createStageRecorder().finish()).toEqual([]);
  });
});

describe('stagesFromDeployment', () => {
  const times = {
    createdAt: CREATED,
    buildingAt: CREATED + 2_100,
    ready: CREATED + 38_500,
  };
  const READY = 'READY' as const;

  it.each([
    [
      'a ready deployment with a queue and a build',
      { ...times, readyState: READY },
      [
        { name: 'queued', durationMs: 2_100 },
        { name: 'building', durationMs: 36_400 },
      ],
    ],
    // The API gives `createdAt` as `buildingAt` for a deployment with no build.
    ['no build', { ...times, readyState: READY, buildingAt: CREATED }, []],
    [
      'a build with no duration',
      { ...times, readyState: READY, ready: times.buildingAt },
      [],
    ],
    [
      'reversed times',
      { ...times, readyState: READY, buildingAt: CREATED - 1 },
      [],
    ],
    ['a build in progress', { ...times, readyState: 'BUILDING' as const }, []],
    ['a failed build', { ...times, readyState: 'ERROR' as const }, []],
    [
      'no ready time',
      { readyState: READY, createdAt: CREATED, buildingAt: CREATED + 1 },
      [],
    ],
    ['no fields', {}, []],
  ])('reads %s', (_name, deployment, expected) => {
    expect(stagesFromDeployment(deployment)).toEqual(expected);
  });
});

describe('stageOf', () => {
  it.each([
    ['QUEUED', 'queued'],
    ['INITIALIZING', 'queued'],
    ['BUILDING', 'building'],
    ['READY', 'aliasing'],
    ['ERROR', undefined],
    ['CANCELED', undefined],
    ['BLOCKED', undefined],
  ] as const)('maps %s to %s', (readyState, stage) => {
    expect(stageOf(readyState)).toBe(stage);
  });
});

describe('formatStageLine', () => {
  it('names the stage, and the stage before it with its duration', () => {
    expect(formatStageLine('queued')).toBe('Queued…');
    expect(
      formatStageLine('building', { name: 'queued', durationMs: 2_149 })
    ).toBe('Building… (queued 2.1s)');
  });
});
