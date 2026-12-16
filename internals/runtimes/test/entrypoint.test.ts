import { describe, expect, test } from 'vitest';
import {
  isNodeScheduleEntrypoint,
  parsePythonScheduleModule,
} from '../src/entrypoint';

describe('parsePythonScheduleModule', () => {
  test.each([
    ['jobs', ['jobs/__init__.py', 'jobs.py']],
    ['jobs.tasks', ['jobs/tasks/__init__.py', 'jobs/tasks.py']],
    [
      '_jobs.nightly_v2',
      ['_jobs/nightly_v2/__init__.py', '_jobs/nightly_v2.py'],
    ],
  ])('parses module %s', (entrypoint, sourceFiles) => {
    expect(parsePythonScheduleModule(entrypoint)).toEqual({
      moduleName: entrypoint,
      sourceFiles,
    });
  });

  test.each([
    'jobs/tasks',
    'jobs/tasks.py',
    'jobs.py',
    'jobs.ts',
    'jobs.mjs',
    'jobs.tasks:run',
    '1jobs',
    'jobs..tasks',
    '.jobs',
  ])('rejects %s', entrypoint => {
    expect(parsePythonScheduleModule(entrypoint)).toBeNull();
  });
});

describe('isNodeScheduleEntrypoint', () => {
  test.each([
    'cleanup.js',
    'cleanup.mjs',
    'jobs/cleanup.ts',
    'cleanup.mts',
    'cleanup.cts',
  ])('accepts %s', entrypoint => {
    expect(isNodeScheduleEntrypoint(entrypoint)).toBe(true);
  });

  test.each([
    'cleanup.cjs',
    'jobs/cleanup.tsx',
    'jobs/cleanup.jsx',
    'jobs.tasks',
    'jobs/tasks.py',
    // Only JavaScript and TypeScript entrypoints can be patterns.
    'jobs.*',
    'jobs/*.py',
  ])('rejects %s', entrypoint => {
    expect(isNodeScheduleEntrypoint(entrypoint)).toBe(false);
  });
});
