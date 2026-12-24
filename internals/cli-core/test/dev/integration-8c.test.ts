import fs from 'fs-extra';
import { dirname, join, resolve } from 'path';
import _execa, { type ExecaChildProcess } from 'execa';
import { fixture, getDevResourcePorts, sleep, testFixture } from './utils';
import { prepareFixtureCopy, waitForDevReady } from './e2e-fixture-utils';
import nodeFetch from '../../src/util/fetch';

describe('[vercel dev] Pyproject queue subscribers', () => {
  const resultsDir = join(
    __dirname,
    'fixtures',
    'pyproject-subscriber',
    '.results'
  );

  beforeEach(async () => {
    await fs.remove(resultsDir);
  });

  test('[vercel dev] Celery tasks trigger pyproject subscribers', async () => {
    const dir = fixture('pyproject-subscriber');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        // Both workers share one managed environment; an unrelated activated
        // environment must not trip the multi-workspace guard.
        env: {
          VIRTUAL_ENV: join(process.cwd(), '.external-test-venv'),
        },
      },
      ['--local']
    );
    try {
      await readyResolver;

      const enqueueRes = await nodeFetch(`http://localhost:${port}/enqueue`, {
        method: 'POST',
      });
      expect(enqueueRes.status).toBe(200);

      const highResultPath = join(resultsDir, 'high-priority.json');
      const lowResultPath = join(resultsDir, 'low-priority.json');
      let highResult: any = null;
      let lowResult: any = null;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (
          (await fs.pathExists(highResultPath)) &&
          (await fs.pathExists(lowResultPath))
        ) {
          highResult = await fs.readJson(highResultPath);
          lowResult = await fs.readJson(lowResultPath);
          break;
        }
      }

      expect(highResult).toEqual({
        requestId: 'dev-celery-high',
        priority: 'high-priority',
        sum: 42,
      });
      expect(lowResult).toEqual({
        requestId: 'dev-celery-low',
        priority: 'low-priority',
        sum: 42,
      });
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] APScheduler pyproject subscriber', () => {
  const resultsDir = join(
    __dirname,
    'fixtures',
    'services-v2-apscheduler',
    '.results'
  );

  beforeEach(async () => {
    await fs.remove(resultsDir);
  });

  test('[vercel dev] first request activates the scheduler and the wake chain ticks', async () => {
    const dir = fixture('services-v2-apscheduler');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // Traffic-driven activation: the first web request publishes the
      // durable start message; the sidecar starts the scheduler and keeps
      // it alive through delayed wake messages on the dev queue broker.
      const res = await nodeFetch(`http://localhost:${port}/`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ service: 'web' });

      // Two ticks prove the chain advances (start -> wake -> wake), not
      // just a single delivery.
      const ticksPath = join(resultsDir, 'ticks.log');
      let ticks: string[] = [];
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        if (await fs.pathExists(ticksPath)) {
          const contents = await fs.readFile(ticksPath, 'utf8');
          ticks = contents.split('\n').filter(Boolean);
          if (ticks.length >= 2) break;
        }
      }

      expect(ticks.length).toBeGreaterThanOrEqual(2);
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] Worker service', () => {
  const resultsDir = join(__dirname, 'fixtures', 'services-worker', '.results');

  beforeEach(async () => {
    await fs.remove(resultsDir);
  });

  test('[vercel dev] web send() triggers exact and wildcard worker execution', async () => {
    const dir = fixture('services-worker');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_SERVICES: '1',
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      const enqueueRes = await nodeFetch(`http://localhost:${port}/enqueue`, {
        method: 'POST',
      });
      expect(enqueueRes.status).toBe(200);
      const enqueueJson = await enqueueRes.json();
      expect(enqueueJson).toHaveProperty('messageId');

      // Poll for both worker side-effect files
      const exactResultPath = join(resultsDir, 'worker_exact_result.json');
      const wildcardResultPath = join(
        resultsDir,
        'worker_wildcard_result.json'
      );
      let exactResult: any = null;
      let wildcardResult: any = null;
      for (let i = 0; i < 30; i++) {
        await sleep(500);
        if (!exactResult && (await fs.pathExists(exactResultPath))) {
          exactResult = await fs.readJson(exactResultPath);
        }
        if (!wildcardResult && (await fs.pathExists(wildcardResultPath))) {
          wildcardResult = await fs.readJson(wildcardResultPath);
        }
        if (exactResult && wildcardResult) break;
      }

      expect(exactResult).not.toBeNull();
      expect(exactResult).toHaveProperty('received', true);
      expect(exactResult.message).toHaveProperty('action', 'test');
      expect(exactResult.message).toHaveProperty('value', 42);

      expect(wildcardResult).not.toBeNull();
      expect(wildcardResult).toHaveProperty('received', true);
      expect(wildcardResult.message).toHaveProperty('action', 'test');
      expect(wildcardResult.message).toHaveProperty('value', 42);
    } finally {
      await dev.kill();
    }
  });
});

describe('[vercel dev] Queues + Runtime Cache across services', () => {
  test('[vercel dev] external Python worker polls and uses the shared Runtime Cache', async () => {
    const dir = await prepareFixtureCopy(
      join(__dirname, 'fixtures', 'services-queue-cache')
    );
    const { queuePort, runtimeCachePort } = getDevResourcePorts();
    let dev: Awaited<ReturnType<typeof testFixture>>['dev'] | undefined;
    let worker: ExecaChildProcess | undefined;

    try {
      const fixtureRun = await testFixture(
        dir,
        {
          skipNpmInstall: true,
          env: {
            VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
          },
        },
        [
          '--local',
          `--queue-port=${queuePort}`,
          `--runtime-cache-port=${runtimeCachePort}`,
        ]
      );
      dev = fixtureRun.dev;
      const { port, readyResolver } = fixtureRun;

      await readyResolver;
      await waitForDevReady(
        dev,
        `http://localhost:${port}`,
        '/api/status?taskId=ready'
      );

      // Publish before the external consumer group exists to verify that a
      // poll-mode group starts at the beginning of the retained topic.
      const enqueueRes = await nodeFetch(
        `http://localhost:${port}/api/enqueue`,
        {
          method: 'POST',
        }
      );
      expect(enqueueRes.status).toBe(200);
      const { taskId, messageId } = await enqueueRes.json();
      expect(taskId).toBeTruthy();
      expect(messageId).toBeTruthy();

      const backendDir = resolve(dir, 'backend');
      const pythonBin = join(
        backendDir,
        '.venv',
        process.platform === 'win32' ? 'Scripts' : 'bin',
        process.platform === 'win32' ? 'python.exe' : 'python'
      );
      let pythonReady = false;
      for (let i = 0; i < 150; i++) {
        if (await fs.pathExists(pythonBin)) {
          const importCheck = await _execa(
            pythonBin,
            ['-c', 'import vercel.cache; import vercel.queue'],
            { cwd: backendDir, reject: false }
          );
          if (importCheck.exitCode === 0) {
            pythonReady = true;
            break;
          }
        }
        await sleep(2_000);
      }
      expect(pythonReady).toBe(true);

      worker = _execa(pythonBin, ['poll_worker.py'], {
        cwd: backendDir,
        reject: false,
        timeout: 30_000,
        env: {
          ...process.env,
          VERCEL_QUEUE_BASE_URL: `http://127.0.0.1:${queuePort}`,
          VERCEL_QUEUE_TOKEN: 'vc-dev-token',
          VERCEL_REGION: 'dev1',
          RUNTIME_CACHE_ENDPOINT: `http://127.0.0.1:${runtimeCachePort}/v1/suspense-cache/`,
          RUNTIME_CACHE_HEADERS: JSON.stringify({
            authorization: 'Bearer vc-dev-token',
          }),
        },
      });
      const workerResult = await worker;
      expect(
        workerResult.exitCode,
        `Python worker failed:\n${workerResult.stdout}\n${workerResult.stderr}`
      ).toBe(0);

      // Next.js reads the external worker's completion from the shared store.
      let status: any = null;
      for (let i = 0; i < 60; i++) {
        await sleep(500);
        const statusRes = await nodeFetch(
          `http://localhost:${port}/api/status?taskId=${taskId}`
        );
        if (statusRes.status !== 200) continue;
        const json = await statusRes.json();
        if (json.status === 'completed') {
          status = json;
          break;
        }
      }

      expect(status).not.toBeNull();
      expect(status.completion).toMatchObject({
        completed: true,
        messageId,
      });
    } finally {
      if (worker?.exitCode === null) {
        worker.kill('SIGTERM', { forceKillAfterTimeout: 5000 });
        await worker.catch(() => null);
      }
      try {
        await dev?.kill();
      } finally {
        await fs.remove(dirname(dir));
      }
    }
  });
});

describe('[vercel dev] Schedule-triggered job service', () => {
  const resultsDir = join(__dirname, 'fixtures', 'services-cron', '.results');

  beforeEach(async () => {
    await fs.remove(resultsDir);
  });

  test('[vercel dev] trigger schedule-triggered job via proxy', async () => {
    const dir = fixture('services-cron');
    const { dev, port, readyResolver } = await testFixture(
      dir,
      {
        skipNpmInstall: true,
        env: {
          VERCEL_USE_EXPERIMENTAL_SERVICES: '1',
          VERCEL_USE_EXPERIMENTAL_FRAMEWORKS: '1',
        },
      },
      ['--local']
    );

    try {
      await readyResolver;

      // Trigger the service directly via the proxy to not wait for a minute
      const cronRes = await nodeFetch(
        `http://localhost:${port}/_svc/cron/crons/task/run_cron_task`,
        { method: 'POST' }
      );
      expect(cronRes.status).toBe(200);
      const cronJson = await cronRes.json();
      expect(cronJson).toHaveProperty('ok', true);

      const cronResultPath = join(resultsDir, 'cron_result.json');
      expect(await fs.pathExists(cronResultPath)).toBe(true);
      const cronResult = await fs.readJson(cronResultPath);
      expect(cronResult).toHaveProperty('executed', true);
    } finally {
      await dev.kill();
    }
  });
});
