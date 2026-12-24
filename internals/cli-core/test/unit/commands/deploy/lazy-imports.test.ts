import { expect, it, vi } from 'vitest';

// Each of these is only needed on some deploy paths and pulls in large
// dependencies (zod, YAML, `@vercel/fs-detectors`, config validation, table
// and prompt code). A mock factory runs only when its module is imported.
const loaded = vi.hoisted(() => new Set<string>());
vi.mock('../../../../src/commands/deploy/describe', () => {
  loaded.add('deploy describe');
  return { default: vi.fn() };
});
vi.mock('../../../../src/util/services/migrate-experimental-services', () => {
  loaded.add('services migration');
  return { promptExperimentalServicesMigration: vi.fn() };
});
vi.mock('../../../../src/util/output/table', () => {
  loaded.add('table');
  return { default: vi.fn() };
});
vi.mock('../../../../src/util/git/connect-git-provider', () => {
  loaded.add('git provider');
  return {};
});

it('loads optional deploy code only when a deploy needs it', async () => {
  await import('../../../../src/commands/deploy');
  expect([...loaded]).toEqual([]);
});
