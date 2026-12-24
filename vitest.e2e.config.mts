import { defineConfig, mergeConfig } from 'vite';
import baseConfig from './vitest.config.mts';

const maxWorkers = Number(process.env.E2E_MAX_WORKERS) || 4;
const maxConcurrency = Number(process.env.E2E_MAX_CONCURRENCY) || 8;

// I/O-bound remote deployment E2E suites spend most of their time waiting on
// Vercel builds and HTTP probes. Vitest's default maxWorkers (availableParallelism - 1)
// collapses to 1 worker on 2-vCPU GitHub Actions runners; override both file-level
// workers and intra-file `it.concurrent` concurrency for remote deployment suites.
export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      maxWorkers,
      maxConcurrency,
    },
  })
);
