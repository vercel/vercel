import { quarantineRunner } from '../quarantine-runner.ts';

export default quarantineRunner([
  {
    file: 'quarantined.fixture.ts',
    test: 'quarantined',
    issue: 'https://github.com/vercel/vercel-internal/issues/1',
    since: '2026-11-03',
  },
]);
