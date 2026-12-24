import { describe, expect, it, vi, beforeEach } from 'vitest';
import sleep from 'sleep-promise';
import type {
  Deployment,
  DeploymentAliasAssignedEvent,
  VercelClientOptions,
} from '../src/types';
import { checkDeploymentStatus } from '../src/check-deployment-status';

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }));

vi.mock('../src/utils', async () => {
  const actual = await vi.importActual('../src/utils');
  return {
    ...actual,
    fetchApi: mockFetch,
  };
});

vi.mock('sleep-promise', () => ({
  default: vi.fn().mockResolvedValue(undefined),
}));

function mockDeployment(): Deployment {
  return {
    id: 'dpl_123',
    name: 'test-deployment',
    url: 'test.vercel.app',
    readyState: 'QUEUED',
    alias: ['test.vercel.app'],
    aliasAssigned: false,
    target: 'production',
  } as Deployment;
}

function mockAliasAssignedEvent(
  overrides: Partial<DeploymentAliasAssignedEvent> = {}
): DeploymentAliasAssignedEvent {
  return {
    type: 'alias-assigned',
    deploymentId: 'dpl_123',
    date: 1783370781619,
    alias: ['final.vercel.app'],
    aliasError: null,
    aliasWarning: null,
    ...overrides,
  };
}

function mockClientOptions(): VercelClientOptions {
  return {
    token: 'test-token',
    path: '/test/path',
  };
}

function mockResponse(
  status: number,
  body: any = {},
  headers: Record<string, string> = {}
) {
  return {
    status,
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    },
    json: vi.fn().mockResolvedValue(body),
  };
}

describe('checkDeploymentStatus()', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0.1);
  });

  describe('retry logic', () => {
    it('should retry on HTTP 429 or 503 with Retry-After header', async () => {
      const mockDateString = 'Tue, 29 Oct 2024 16:56:32 GMT';
      vi.setSystemTime(Date.parse(mockDateString) - 7_000);

      mockFetch
        .mockResolvedValueOnce(mockResponse(429, {}, { 'retry-after': '6' }))
        .mockResolvedValueOnce(
          mockResponse(503, {}, { 'retry-after': mockDateString })
        )
        .mockResolvedValueOnce(
          mockResponse(200, {
            ...mockDeployment(),
            readyState: 'READY',
          })
        );

      const iterator = checkDeploymentStatus(
        mockDeployment(),
        mockClientOptions()
      );
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'ready',
        payload: expect.objectContaining({ readyState: 'READY' }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(3);
      // 6_000 + 3_000 skew (RETRY_DELAY_SKEW_MS * 0.1)
      expect(sleep).toHaveBeenCalledWith(9_000);
      // 7_000 + 3_000 skew
      expect(sleep).toHaveBeenCalledWith(10_000);
    });

    it('should retry up to 5 times on consecutive failures', async () => {
      mockFetch.mockResolvedValue(mockResponse(500, { error: 'mock error' }));

      const iterator = checkDeploymentStatus(
        mockDeployment(),
        mockClientOptions()
      );
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: 'mock error',
      });
      // 5_000 + 3_000 skew (RETRY_DELAY_SKEW_MS * 0.1)
      expect(sleep).toHaveBeenCalledWith(8_000);
      expect(mockFetch).toHaveBeenCalledTimes(5);
    });

    it('invokes onRetryAfterWait on 429 and 503 with Retry-After, not on 500', async () => {
      const onRetryAfterWait = vi.fn();
      mockFetch
        .mockResolvedValueOnce(mockResponse(429, {}, { 'retry-after': '10' }))
        .mockResolvedValueOnce(mockResponse(503, {}, { 'retry-after': '12' }))
        .mockResolvedValueOnce(mockResponse(500, {}))
        .mockResolvedValueOnce(
          mockResponse(200, {
            ...mockDeployment(),
            readyState: 'READY',
          })
        );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        onRetryAfterWait,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'ready',
        payload: expect.objectContaining({ readyState: 'READY' }),
      });
      expect(onRetryAfterWait).toHaveBeenCalledTimes(2);
      expect(onRetryAfterWait).toHaveBeenNthCalledWith(1, {
        status: 429,
        waitMs: 13_000,
        retryAfterMs: 10_000,
        attempt: 1,
        maxRetries: 4,
      });
      expect(onRetryAfterWait).toHaveBeenNthCalledWith(2, {
        status: 503,
        waitMs: 15_000,
        retryAfterMs: 12_000,
        attempt: 2,
        maxRetries: 4,
      });
    });

    it('fails immediately on 429 without sleeping when noRetry is true', async () => {
      const onRetryAfterWait = vi.fn();
      mockFetch.mockResolvedValueOnce(
        mockResponse(
          429,
          { error: { code: 'rate_limited', message: 'Too many requests' } },
          { 'retry-after': '60' }
        )
      );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
        onRetryAfterWait,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          deploymentId: 'dpl_123',
          message:
            "Could not confirm the status of deployment dpl_123 because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
      expect(onRetryAfterWait).not.toHaveBeenCalled();
    });

    it('reports deployment_status_unavailable when 429 retries are exhausted', async () => {
      mockFetch.mockResolvedValue(
        mockResponse(
          429,
          { error: { code: 'rate_limited', message: 'Too many requests' } },
          { 'retry-after': '10' }
        )
      );

      const iterator = checkDeploymentStatus(
        mockDeployment(),
        mockClientOptions()
      );
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message:
            "Could not confirm the status of deployment dpl_123 because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(5);
    });

    it('returns deployment_status_unavailable on 429 without an error payload when noRetry is true', async () => {
      mockFetch.mockResolvedValueOnce(
        mockResponse(429, {}, { 'retry-after': '60' })
      );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message: expect.stringContaining("Run 'vercel inspect dpl_123'"),
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('fails immediately with deployment_status_unavailable on 503 with Retry-After when noRetry is true', async () => {
      mockFetch.mockResolvedValueOnce(
        mockResponse(
          503,
          { error: { code: 'unavailable', message: 'Try later' } },
          { 'retry-after': '45' }
        )
      );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message:
            "Could not confirm the status of deployment dpl_123 (HTTP 503). The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('still retries a transient 502 with an HTML body when noRetry is true', async () => {
      const html502 = {
        status: 502,
        headers: { get: () => null },
        json: vi
          .fn()
          .mockRejectedValue(
            new SyntaxError(`Unexpected token '<', "<html>502</html>"`)
          ),
      };
      mockFetch.mockResolvedValueOnce(html502).mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeployment(),
          readyState: 'READY',
        })
      );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'ready',
        payload: expect.objectContaining({ readyState: 'READY' }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(html502.json).not.toHaveBeenCalled();
      expect(sleep).toHaveBeenCalledWith(8_000);
    });

    it('returns deployment_status_unavailable instead of SyntaxError when a final 502 has an HTML body', async () => {
      const html502 = () => ({
        status: 502,
        headers: { get: () => null },
        json: vi
          .fn()
          .mockRejectedValue(
            new SyntaxError(`Unexpected token '<', "<html>502</html>"`)
          ),
      });
      mockFetch.mockImplementation(async () => html502());

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message:
            "Could not confirm the status of deployment dpl_123 (HTTP 502). The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(5);
    });

    it('returns deployment_status_unavailable instead of SyntaxError when a 429 has a non-JSON body', async () => {
      mockFetch.mockResolvedValueOnce({
        status: 429,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'retry-after' ? '60' : null,
        },
        json: vi
          .fn()
          .mockRejectedValue(
            new SyntaxError(`Unexpected token '<', "<html>429</html>"`)
          ),
      });

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        noRetry: true,
      });
      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message:
            "Could not confirm the status of deployment dpl_123 because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });
  });

  describe('transport failures', () => {
    const failure = () =>
      Object.assign(new TypeError('fetch failed'), {
        cause: Object.assign(new Error('other side closed'), {
          code: 'UND_ERR_SOCKET',
        }),
      });

    it('retries a dropped status connection', async () => {
      const write = vi
        .spyOn(process.stderr, 'write')
        .mockImplementation(() => true);
      mockFetch
        .mockRejectedValueOnce(failure())
        .mockResolvedValueOnce(
          mockResponse(200, { ...mockDeployment(), readyState: 'READY' })
        );
      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        debug: true,
      });
      expect((await iterator.next()).value.type).toBe('ready');
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(mockFetch.mock.calls[1][3]).toBe(true);
      expect(sleep).toHaveBeenCalledWith(5000);
      write.mockRestore();
    });

    it('retries a connection lost while reading the response body', async () => {
      mockFetch
        .mockResolvedValueOnce({
          ...mockResponse(200),
          json: vi.fn().mockRejectedValue(failure()),
        })
        .mockResolvedValueOnce(
          mockResponse(200, { ...mockDeployment(), readyState: 'READY' })
        );
      expect(
        (
          await checkDeploymentStatus(
            mockDeployment(),
            mockClientOptions()
          ).next()
        ).value.type
      ).toBe('ready');
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('bounds retries and reports unknown status instead of a failed deployment', async () => {
      mockFetch.mockRejectedValue(failure());
      await expect(
        checkDeploymentStatus(mockDeployment(), mockClientOptions()).next()
      ).rejects.toMatchObject({
        code: 'deployment_status_unavailable',
        message: expect.stringContaining('may still complete'),
      });
      expect(mockFetch).toHaveBeenCalledTimes(5);
    });

    it('does not retry a certificate error', async () => {
      const error = Object.assign(new Error('certificate expired'), {
        code: 'CERT_HAS_EXPIRED',
      });
      mockFetch.mockRejectedValue(error);
      await expect(
        checkDeploymentStatus(mockDeployment(), mockClientOptions()).next()
      ).rejects.toBe(error);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });

  describe('alias-assigned stream signal', () => {
    it('finishes from an existing signal without fetching the deployment', async () => {
      const date = 1783370781619;
      const controller = new AbortController();
      controller.abort(
        mockAliasAssignedEvent({
          date,
          aliasWarning: {
            code: 'alias_warning',
            message: 'Alias warning',
          },
        })
      );

      const deployment = {
        ...mockDeployment(),
        alias: ['initial.vercel.app'],
        aliasError: {
          code: 'old_alias_error',
          message: 'Old alias error',
        },
        aliasWarning: null,
      };

      const iterator = checkDeploymentStatus(deployment, {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });

      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: {
          type: 'ready',
          payload: expect.objectContaining({
            readyState: 'READY',
            aliasAssigned: date,
            alias: ['final.vercel.app'],
            aliasError: null,
            aliasWarning: {
              code: 'alias_warning',
              message: 'Alias warning',
            },
            target: 'production',
            url: 'test.vercel.app',
          }),
        },
      });
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: {
          type: 'alias-assigned',
          payload: expect.objectContaining({
            readyState: 'READY',
            aliasAssigned: date,
          }),
        },
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('keeps the latest polling response and cancels the polling timer', async () => {
      const date = 1783370781619;
      const controller = new AbortController();
      const latestDeployment = {
        ...mockDeployment(),
        readyState: 'BUILDING',
        url: 'latest.vercel.app',
        alias: ['latest.example.com'],
      };
      mockFetch.mockResolvedValueOnce(mockResponse(200, latestDeployment));

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'building', payload: latestDeployment },
      });

      const nextEvent = iterator.next();
      await Promise.resolve();
      expect(vi.getTimerCount()).toBe(1);
      controller.abort(
        mockAliasAssignedEvent({
          date,
          alias: ['final.example.com'],
        })
      );

      await expect(nextEvent).resolves.toEqual({
        done: false,
        value: {
          type: 'ready',
          payload: expect.objectContaining({
            readyState: 'READY',
            aliasAssigned: date,
            url: 'latest.vercel.app',
            alias: ['final.example.com'],
          }),
        },
      });
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: {
          type: 'alias-assigned',
          payload: expect.objectContaining({ aliasAssigned: date }),
        },
      });
      expect(vi.getTimerCount()).toBe(0);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it('aborts an in-flight status request when the signal wins', async () => {
      const controller = new AbortController();
      let statusSignal: AbortSignal | undefined;
      mockFetch.mockImplementation((_url, _token, options) => {
        statusSignal = options.signal;
        return new Promise((_resolve, reject) => {
          statusSignal?.addEventListener('abort', () => {
            const error = new Error('aborted');
            error.name = 'AbortError';
            reject(error);
          });
        });
      });

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });
      const nextEvent = iterator.next();
      await vi.waitFor(() => expect(mockFetch).toHaveBeenCalledTimes(1));

      controller.abort(mockAliasAssignedEvent());

      await expect(nextEvent).resolves.toEqual({
        done: false,
        value: {
          type: 'ready',
          payload: expect.objectContaining({ readyState: 'READY' }),
        },
      });
      expect(statusSignal?.aborted).toBe(true);
    });

    it('continues polling for an incomplete stream event', async () => {
      const controller = new AbortController();
      controller.abort({
        type: 'alias-assigned',
        deploymentId: 'dpl_123',
        date: 1783370781619,
      });
      const deployment = {
        ...mockDeployment(),
        readyState: 'READY',
        aliasAssigned: 1783370781619,
      };
      const abortError = new Error('aborted');
      abortError.name = 'AbortError';
      mockFetch
        .mockRejectedValueOnce(abortError)
        .mockResolvedValueOnce(mockResponse(200, deployment));

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });

      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'ready', payload: deployment },
      });
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'alias-assigned', payload: deployment },
      });
      expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    it('continues polling when no stream signal arrives', async () => {
      const controller = new AbortController();
      const deployment = {
        ...mockDeployment(),
        readyState: 'READY',
        aliasAssigned: 1783370781619,
      };
      mockFetch.mockResolvedValueOnce(mockResponse(200, deployment));

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });

      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'ready', payload: deployment },
      });
      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: { type: 'alias-assigned', payload: deployment },
      });
      expect(mockFetch).toHaveBeenCalledTimes(1);
      expect(controller.signal.aborted).toBe(false);
    });

    it('continues to return alias errors from polling', async () => {
      const controller = new AbortController();
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeployment(),
          aliasError: { code: 'alias_error', message: 'Alias failed' },
        })
      );

      const iterator = checkDeploymentStatus(mockDeployment(), {
        ...mockClientOptions(),
        aliasAssignedSignal: controller.signal,
      });

      await expect(iterator.next()).resolves.toEqual({
        done: false,
        value: {
          type: 'error',
          payload: { code: 'alias_error', message: 'Alias failed' },
        },
      });
    });
  });
  describe('blocked deployments', () => {
    it('stops polling with a `blocked` event for a BLOCKED deployment', async () => {
      const blocked = {
        ...mockDeployment(),
        readyState: 'BLOCKED',
        alwaysRefuseToBuild: true,
        readyStateReason: 'The commit author is not a member of the team.',
        errorLink: 'https://vercel.com/docs/errors/team-access-required',
        seatBlock: {
          blockCode: 'COMMIT_AUTHOR_REQUIRED',
          isVerified: true,
        },
      };
      mockFetch.mockResolvedValue(mockResponse(200, blocked));

      const events = [];
      for await (const event of checkDeploymentStatus(
        mockDeployment(),
        mockClientOptions()
      )) {
        events.push(event);
      }

      expect(events).toEqual([{ type: 'blocked', payload: blocked }]);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });
  });
});
