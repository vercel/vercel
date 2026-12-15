import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { listen } from 'async-listen';
import retry from 'async-retry';
import stripAnsi from 'strip-ansi';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import api from '../../../src/commands/api';
import output from '../../../src/output-manager';
import Client from '../../../src/util/client';
import addDomain from '../../../src/util/domains/add-domain';
import Now from '../../../src/util/index';
import { startJsonOutput } from '../../../src/util/json-output';
import { formatRetryWait } from '../../../src/util/rate-limit-retry';
import { TelemetryEventStore } from '../../../src/util/telemetry';
import { client } from '../../mocks/client';

const sleeps = vi.hoisted(() => [] as number[]);
vi.mock('../../../src/util/sleep', () => ({
  default: vi.fn(async (ms: number, signal?: AbortSignal) => {
    if (signal?.aborted) {
      throw (
        signal.reason ??
        Object.assign(new Error('The operation was aborted.'), {
          name: 'AbortError',
        })
      );
    }
    sleeps.push(ms);
  }),
}));

describe('formatRetryWait()', () => {
  it.each([
    [0, '1s'],
    [1, '1s'],
    [500, '1s'],
    [1_000, '1s'],
    [15_200, '16s'],
    [59_000, '59s'],
    [59_100, '1m'],
    [60_000, '1m'],
    [71_000, '1m 11s'],
    [91_000, '1m 31s'],
    [120_000, '2m'],
    [3_600_000, '1h'],
    [3_660_000, '1h 1m'],
    [3_665_000, '1h 1m 5s'],
    [86_400_000, '24h'],
  ])('formats %ims as %s', (inputMs, expected) => {
    expect(formatRetryWait(inputMs)).toBe(expected);
  });
});

describe('429 rate-limit feedback and --no-retry', () => {
  beforeEach(() => {
    sleeps.length = 0;
    client.reset();
    vi.spyOn(Math, 'random').mockReturnValue(0);
    // Keep async-retry's own backoff instant so tests don't spend 1s+ per retry.
    vi.spyOn(client, 'retry').mockImplementation((fn, opts) =>
      retry(fn, {
        retries: 3,
        minTimeout: 1,
        maxTimeout: 1,
        onRetry: client._onRetry,
        ...opts,
      })
    );
  });

  afterEach(() => {
    output.initialize({ debug: false, quiet: false });
    vi.restoreAllMocks();
  });

  it.each([
    { label: 'interactive', nonInteractive: false, isTTY: true },
    { label: 'non-interactive', nonInteractive: true, isTTY: false },
  ])('warns on stderr with wait duration and retries on 429 in $label mode', async ({
    nonInteractive,
    isTTY,
  }) => {
    let attempts = 0;
    client.scenario.get('/v1/security/firewall/bypass', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.set('Retry-After', '71');
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many requests' },
        });
        return;
      }
      res.json({ bypass: [] });
    });

    client.nonInteractive = nonInteractive;
    (client.stderr as { isTTY: boolean }).isTTY = isTTY;
    (client.stdout as { isTTY: boolean }).isTTY = isTTY;

    const result = await client.fetch('/v1/security/firewall/bypass', {
      retry: { retries: 3 },
    });

    expect(result).toEqual({ bypass: [] });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([71_000]);
    expect(client.stdout.getFullOutput()).toBe('');
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      '! Rate limited by the Vercel API. Retrying in 1m 11s (retry 1 of 3). Use --no-retry to fail immediately.'
    );
  });

  it('includes random skew in the reported wait duration when Retry-After is missing', async () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.5);
    let attempts = 0;
    client.scenario.get('/v1/rate-limit-no-header', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many requests' },
        });
        return;
      }
      res.json({ ok: true });
    });

    const result = await client.fetch('/v1/rate-limit-no-header', {
      retry: { retries: 1 },
    });

    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([15_000]);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      '! Rate limited by the Vercel API. Retrying in 15s. Use --no-retry to fail immediately.'
    );
  });

  it('uses service-unavailable copy for 503 with Retry-After', async () => {
    let attempts = 0;
    client.scenario.get('/v1/unavailable', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.set('Retry-After', '12');
        res.status(503).json({
          error: { code: 'unavailable', message: 'Temporarily unavailable' },
        });
        return;
      }
      res.json({ ok: true });
    });

    const result = await client.fetch('/v1/unavailable', {
      retry: { retries: 2 },
    });

    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([12_000]);
    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain(
      '! Vercel API is temporarily unavailable. Retrying in 12s (retry 1 of 2). Use --no-retry to fail immediately.'
    );
    expect(stderr).not.toContain('Rate limited');
  });

  it('suppresses human retry prose when strict --json quiet mode is active, while keeping --debug', async () => {
    let attempts = 0;
    client.scenario.get('/v1/json-rate-limit', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.set('Retry-After', '10');
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many requests' },
        });
        return;
      }
      res.json({ ok: true });
    });

    startJsonOutput(client);
    const result = await client.fetch('/v1/json-rate-limit', {
      retry: { retries: 2 },
    });

    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([10_000]);
    expect(client.stderr.getFullOutput()).toBe('');

    // With --debug enabled, diagnostic timing still goes to stderr in quiet mode.
    attempts = 0;
    sleeps.length = 0;
    output.initialize({ debug: true });
    await client.fetch('/v1/json-rate-limit', { retry: { retries: 2 } });
    const debugStderr = stripAnsi(client.stderr.getFullOutput());
    expect(debugStderr).toContain(
      'HTTP 429: waiting 10000ms (Retry-After: 10000ms) before retry 1 of 2'
    );
    expect(debugStderr).not.toContain('! Rate limited');
  });

  it('does not sleep or warn on the final failed 429 attempt', async () => {
    let attempts = 0;
    client.scenario.get('/v1/always-429', (_req, res) => {
      attempts++;
      res.set('Retry-After', '60');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests' },
      });
    });

    await expect(
      client.fetch('/v1/always-429', { retry: { retries: 2 } })
    ).rejects.toMatchObject({ status: 429 });

    expect(attempts).toBe(3);
    expect(sleeps).toEqual([60_000, 60_000]);
    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('(retry 1 of 2)');
    expect(stderr).toContain('(retry 2 of 2)');
    expect(stderr).not.toContain('(retry 3 of 2)');
  });

  it('fails immediately on 429 without sleeping or warning when noRetry is true', async () => {
    let attempts = 0;
    client.scenario.get('/v1/fail-fast-429', (_req, res) => {
      attempts++;
      res.set('Retry-After', '91');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests' },
      });
    });

    client.noRetry = true;
    await expect(
      client.fetch('/v1/fail-fast-429', { retry: { retries: 3 } })
    ).rejects.toMatchObject({ status: 429 });

    expect(attempts).toBe(1);
    expect(sleeps).toEqual([]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('fails immediately on 503 with Retry-After when noRetry is true', async () => {
    let attempts = 0;
    client.scenario.get('/v1/fail-fast-503', (_req, res) => {
      attempts++;
      res.set('Retry-After', '30');
      res.status(503).json({
        error: { code: 'unavailable', message: 'Temporarily unavailable' },
      });
    });

    client.noRetry = true;
    await expect(
      client.fetch('/v1/fail-fast-503', { retry: { retries: 3 } })
    ).rejects.toMatchObject({ status: 503 });

    expect(attempts).toBe(1);
    expect(sleeps).toEqual([]);
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('still resends after SAML re-authentication when noRetry is true', async () => {
    let attempts = 0;
    client.scenario.get('/v1/saml-protected', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.status(403).json({
          error: {
            code: 'forbidden',
            message: 'SAML authentication required',
            saml: true,
            teamId: 'team_saml',
            scope: 'acme',
          },
        });
        return;
      }
      res.json({ ok: true });
    });

    const reauthSpy = vi
      .spyOn(client, 'reauthenticate')
      .mockResolvedValue(undefined);

    client.noRetry = true;
    const result = await client.fetch('/v1/saml-protected', {
      retry: { retries: 3 },
    });

    expect(result).toEqual({ ok: true });
    expect(reauthSpy).toHaveBeenCalledTimes(1);
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([]);
  });

  it('still retries non-rate-limit 500 responses when noRetry is true', async () => {
    let attempts = 0;
    client.scenario.get('/v1/transient-500', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.status(500).json({
          error: { code: 'internal_error', message: 'Server error' },
        });
        return;
      }
      res.json({ ok: true });
    });

    client.noRetry = true;
    const result = await client.fetch('/v1/transient-500', {
      retry: { retries: 3 },
    });

    expect(result).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([]);
  });

  it('fails immediately without outer retries in addDomain() when noRetry is true', async () => {
    let attempts = 0;
    client.scenario.post('/v7/domains', (_req, res) => {
      attempts++;
      res.set('Retry-After', '60');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests' },
      });
    });

    client.noRetry = true;
    await expect(
      addDomain(client, 'example.com', 'acme')
    ).rejects.toMatchObject({ status: 429 });

    expect(attempts).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it('bails immediately when aborted during a 429 retry wait', async () => {
    const controller = new AbortController();
    let attempts = 0;
    client.scenario.get('/v1/abort-during-429', (_req, res) => {
      attempts++;
      res.set('Retry-After', '60');
      res.status(429).json({
        error: { code: 'rate_limited', message: 'Too many requests' },
      });
    });

    const sleepMod = await import('../../../src/util/sleep');
    vi.mocked(sleepMod.default).mockImplementationOnce(async (_ms, signal) => {
      controller.abort(
        Object.assign(new Error('Aborted'), { name: 'AbortError' })
      );
      if (signal?.aborted) {
        throw signal.reason;
      }
    });

    await expect(
      client.fetch('/v1/abort-during-429', {
        retry: { retries: 3 },
        signal: controller.signal,
      })
    ).rejects.toMatchObject({ name: 'AbortError' });

    expect(attempts).toBe(1);
  });

  it('warns and honors noRetry in legacy Now.fetch()', async () => {
    let attempts = 0;
    client.scenario.get('/v1/legacy-429', (_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.set('Retry-After', '45');
        res.status(429).json({
          error: { code: 'rate_limited', message: 'Too many requests' },
        });
        return;
      }
      res.json({ ok: true });
    });

    const now = new Now({ client });
    vi.spyOn(now, 'retry').mockImplementation((fn, opts) =>
      retry(fn, {
        retries: 3,
        minTimeout: 1,
        maxTimeout: 1,
        ...opts,
      })
    );

    const res = await now.fetch('/v1/legacy-429', { retry: { retries: 2 } });
    expect(res).toEqual({ ok: true });
    expect(attempts).toBe(2);
    expect(sleeps).toEqual([45_000]);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      '! Rate limited by the Vercel API. Retrying in 45s (retry 1 of 2). Use --no-retry to fail immediately.'
    );

    // Now verify noRetry fails immediately on Now.fetch()
    attempts = 0;
    sleeps.length = 0;
    client.noRetry = true;
    await expect(
      now.fetch('/v1/legacy-429', { retry: { retries: 2 } })
    ).rejects.toMatchObject({ status: 429 });
    expect(attempts).toBe(1);
    expect(sleeps).toEqual([]);

    // Verify deployment_status_unavailable preserves code and inspect guidance.
    const statusErr = {
      code: 'deployment_status_unavailable',
      message:
        "Could not confirm the status of deployment dpl_123 because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
    };
    const handled = await now.handleDeploymentError(statusErr, { env: {} });
    expect(handled).toBe(statusErr);
  });

  it('warns on 429 and fails fast with --no-retry in vercel api using a real Client', async () => {
    let attempts = 0;
    const server = createServer((_req, res) => {
      attempts++;
      if (attempts === 1) {
        res.writeHead(429, {
          'content-type': 'application/json',
          'retry-after': '71',
        });
        res.end(
          JSON.stringify({
            error: { code: 'rate_limited', message: 'Too many requests' },
          })
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ bypass: [] }));
    });
    const url = await listen(server);
    const makeStream = () => {
      const stream = new PassThrough() as PassThrough & {
        isTTY: boolean;
        columns: number;
      };
      stream.isTTY = false;
      stream.columns = 80;
      let text = '';
      stream.on('data', chunk => {
        text += chunk.toString();
      });
      return { stream, getOutput: () => text };
    };

    try {
      // 1. Default run: warns on stderr, sleeps, retries, succeeds with clean JSON stdout.
      const out1 = makeStream();
      const err1 = makeStream();
      output.initialize({
        stream: err1.stream as any,
        debug: false,
        quiet: false,
      });
      const realClient1 = new Client({
        apiUrl: url.href.replace(/\/$/, ''),
        stdin: new PassThrough() as any,
        stdout: out1.stream as any,
        stderr: err1.stream as any,
        authConfig: { token: 'token_dummy' },
        config: {},
        argv: [
          process.execPath,
          'vc.js',
          'api',
          '/v1/security/firewall/bypass',
        ],
        telemetryEventStore: new TelemetryEventStore({
          isDebug: false,
          config: undefined,
        }),
        nonInteractive: true,
      });
      vi.spyOn(realClient1, 'retry').mockImplementation((fn, opts) =>
        retry(fn, {
          retries: 3,
          minTimeout: 1,
          maxTimeout: 1,
          onRetry: realClient1._onRetry,
          ...opts,
        })
      );

      const exitCode1 = await api(realClient1);
      expect(exitCode1).toBe(0);
      expect(attempts).toBe(2);
      expect(sleeps).toEqual([71_000]);
      expect(out1.getOutput()).toBe('{"bypass":[]}\n');
      expect(stripAnsi(err1.getOutput())).toContain(
        '! Rate limited by the Vercel API. Retrying in 1m 11s (retry 1 of 3). Use --no-retry to fail immediately.'
      );

      // 2. With --no-retry: fails immediately on first 429 without sleeping or retrying.
      attempts = 0;
      sleeps.length = 0;
      const out2 = makeStream();
      const err2 = makeStream();
      output.initialize({
        stream: err2.stream as any,
        debug: false,
        quiet: false,
      });
      const realClient2 = new Client({
        apiUrl: url.href.replace(/\/$/, ''),
        stdin: new PassThrough() as any,
        stdout: out2.stream as any,
        stderr: err2.stream as any,
        authConfig: { token: 'token_dummy' },
        config: {},
        argv: [
          process.execPath,
          'vc.js',
          'api',
          '/v1/security/firewall/bypass',
          '--no-retry',
        ],
        telemetryEventStore: new TelemetryEventStore({
          isDebug: false,
          config: undefined,
        }),
        nonInteractive: true,
        noRetry: true,
      });

      const exitCode2 = await api(realClient2);
      expect(exitCode2).toBe(1);
      expect(attempts).toBe(1);
      expect(sleeps).toEqual([]);
      expect(out2.getOutput()).toBe('');
      const stderr2 = stripAnsi(err2.getOutput());
      expect(stderr2).toContain('Too many requests (429)');
      expect(stderr2).not.toContain('Retrying in');
    } finally {
      output.initialize({ stream: client.stderr });
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
  });
});
