import { describe, expect, it } from 'vitest';
import { isValidDockerfileStage, splitDockerfileEntrypoint } from '../src';

describe('splitDockerfileEntrypoint', () => {
  it.each([
    ['Dockerfile', { path: 'Dockerfile' }],
    ['docker/Dockerfile.worker', { path: 'docker/Dockerfile.worker' }],
    ['Dockerfile#worker', { path: 'Dockerfile', buildTarget: 'worker' }],
    [
      'docker/Containerfile#web',
      { path: 'docker/Containerfile', buildTarget: 'web' },
    ],
    [
      'docker\\Dockerfile#web',
      { path: 'docker\\Dockerfile', buildTarget: 'web' },
    ],
    ['Dockerfile#', { path: 'Dockerfile', buildTarget: '' }],
    ['#web', { path: '', buildTarget: 'web' }],
    ['a#b/Dockerfile', { path: 'a#b/Dockerfile' }],
    ['a#b/Dockerfile#web', { path: 'a#b/Dockerfile', buildTarget: 'web' }],
    ['Dockerfile#a#b', { path: 'Dockerfile', buildTarget: 'a#b' }],
  ])('splits %j', (entrypoint, expected) => {
    expect(splitDockerfileEntrypoint(entrypoint)).toEqual(expected);
  });
});

describe('isValidDockerfileStage', () => {
  it.each([
    ['worker', true],
    ['build-2.final_stage', true],
    ['a'.repeat(256), true],
    ['', false],
    ['Worker', false],
    ['1worker', false],
    ['-worker', false],
    ['web stage', false],
    ['a'.repeat(257), false],
  ])('%j is valid: %s', (stage, valid) => {
    expect(isValidDockerfileStage(stage)).toBe(valid);
  });
});
