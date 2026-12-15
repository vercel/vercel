import { join } from 'path';
import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { Deployment } from '../src/types';

const { mockFetch, mockBuildFileTree } = vi.hoisted(() => ({
  mockFetch: vi.fn(),
  mockBuildFileTree: vi.fn(),
}));

const { mockHashes } = vi.hoisted(() => ({
  mockHashes: vi.fn(),
}));

const { mockCreateTgzFiles } = vi.hoisted(() => ({
  mockCreateTgzFiles: vi.fn(),
}));

const { mockLstatSync, mockPathExists } = vi.hoisted(() => ({
  mockLstatSync: vi.fn(),
  mockPathExists: vi.fn(),
}));

vi.mock('../src/utils', async () => {
  const actual = await vi.importActual('../src/utils');
  return {
    ...actual,
    fetchApi: mockFetch,
    buildFileTree: mockBuildFileTree,
  };
});

vi.mock('../src/utils/hashes', async () => {
  const actual = await vi.importActual('../src/utils/hashes');
  return {
    ...actual,
    hashes: mockHashes,
  };
});

vi.mock('../src/utils/archive', async () => {
  const actual = await vi.importActual('../src/utils/archive');
  return {
    ...actual,
    createTgzFiles: mockCreateTgzFiles,
  };
});

vi.mock('fs-extra', async () => {
  const actual = await vi.importActual('fs-extra');
  return {
    ...actual,
    default: {
      ...actual,
      lstatSync: mockLstatSync,
      pathExists: mockPathExists,
    },
    lstatSync: mockLstatSync,
    pathExists: mockPathExists,
  };
});

function mockDeploymentResponse(): Deployment {
  return {
    id: 'dpl_123',
    name: 'test-deployment',
    url: 'test.vercel.app',
    readyState: 'INITIALIZING',
  } as Deployment;
}

function mockResponse(status: number, body: any = {}) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: () => null,
      entries: () => [][Symbol.iterator](),
    },
    json: vi.fn().mockResolvedValue(body),
  };
}

describe('manual deployment', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    // Default mock for lstatSync - returns directory
    mockLstatSync.mockReturnValue({
      isDirectory: () => true,
      isFile: () => false,
      mode: 0o755,
    });
  });

  describe('createDeployment with manual option', () => {
    it('should validate the path before entering manual mode', async () => {
      const { default: buildCreateDeployment } = await import(
        '../src/create-deployment'
      );
      const createDeployment = buildCreateDeployment();

      const iterator = createDeployment(
        {
          token: 'test-token',
          manual: true,
          prebuilt: true,
        } as Parameters<typeof createDeployment>[0],
        {}
      );

      await expect(iterator.next()).rejects.toMatchObject({
        code: 'missing_path',
      });
      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('should throw error when manual is true but prebuilt is false', async () => {
      const { default: buildCreateDeployment } = await import(
        '../src/create-deployment'
      );
      const createDeployment = buildCreateDeployment();

      const iterator = createDeployment(
        {
          token: 'test-token',
          path: '/test/path',
          manual: true,
          prebuilt: false,
        },
        {}
      );

      await expect(iterator.next()).rejects.toThrow(
        'The `manual` option requires `prebuilt` to be true'
      );
    });

    it('should set VERCEL_MANUAL_PROVISIONING env var and call deploy with empty files', async () => {
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'INITIALIZING',
        })
      );

      const { default: buildCreateDeployment } = await import(
        '../src/create-deployment'
      );
      const createDeployment = buildCreateDeployment();

      const iterator = createDeployment(
        {
          token: 'test-token',
          path: '/test/path',
          manual: true,
          prebuilt: true,
        },
        { name: 'test-deployment' }
      );

      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'created',
        payload: expect.objectContaining({
          id: 'dpl_123',
          readyState: 'INITIALIZING',
        }),
      });

      // Verify the deployment request included the env var
      expect(mockFetch).toHaveBeenCalledWith(
        '/v13/deployments?prebuilt=1',
        'test-token',
        expect.objectContaining({
          body: expect.stringContaining('VERCEL_MANUAL_PROVISIONING'),
        })
      );
    });

    it('should not wait for ready state in manual mode', async () => {
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'INITIALIZING',
        })
      );

      const { default: buildCreateDeployment } = await import(
        '../src/create-deployment'
      );
      const createDeployment = buildCreateDeployment();

      const iterator = createDeployment(
        {
          token: 'test-token',
          path: '/test/path',
          manual: true,
          prebuilt: true,
        },
        { name: 'test-deployment' }
      );

      const events: any[] = [];
      for await (const event of iterator) {
        events.push(event);
      }

      // Should only have 'created' event, no 'ready' or 'alias-assigned'
      expect(events).toHaveLength(1);
      expect(events[0].type).toBe('created');
    });
  });

  describe('continueDeployment', () => {
    it('should error when output directory does not exist', async () => {
      mockPathExists.mockResolvedValueOnce(false);

      const { continueDeployment } = await import('../src/continue');

      const iterator = continueDeployment({
        deploymentId: 'dpl_123',
        path: '/test/path',
        token: 'test-token',
      });

      const result = await iterator.next();

      expect(result.value).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'output_dir_not_found',
        }),
      });
    });

    it('should hash files and call continue endpoint', async () => {
      mockPathExists.mockResolvedValueOnce(true);
      mockBuildFileTree.mockResolvedValueOnce({
        fileList: ['/test/path/.vercel/output/index.html'],
      });

      const mockFilesMap = new Map([
        [
          'abc123',
          {
            names: ['index.html'],
            data: Buffer.from('test'),
            mode: 0o644,
          },
        ],
      ]);
      mockHashes.mockResolvedValueOnce(mockFilesMap);

      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'READY',
          aliasAssigned: true,
        })
      );

      const { continueDeployment } = await import('../src/continue');

      const iterator = continueDeployment({
        deploymentId: 'dpl_123',
        path: '/test/path',
        token: 'test-token',
      });

      const events: any[] = [];
      for await (const event of iterator) {
        events.push(event);
      }

      expect(events.map(e => e.type)).toContain('hashes-calculated');
      expect(mockFetch).toHaveBeenCalledWith(
        '/deployments/dpl_123/continue',
        'test-token',
        expect.objectContaining({
          method: 'POST',
        }),
        undefined
      );
    });

    it('should handle missing_files response from continue endpoint', async () => {
      mockPathExists.mockResolvedValueOnce(true);
      mockBuildFileTree.mockResolvedValueOnce({
        fileList: ['/test/path/.vercel/output/index.html'],
      });

      const mockFilesMap = new Map([
        [
          'abc123',
          {
            names: ['index.html'],
            data: Buffer.from('test'),
            mode: 0o644,
          },
        ],
      ]);
      mockHashes.mockResolvedValueOnce(mockFilesMap);

      // First call returns missing_files error
      mockFetch.mockResolvedValueOnce(
        mockResponse(400, {
          error: {
            code: 'missing_files',
            missing: ['abc123'],
          },
        })
      );

      const { continueDeployment } = await import('../src/continue');

      const iterator = continueDeployment({
        deploymentId: 'dpl_123',
        path: '/test/path',
        token: 'test-token',
      });

      const events: any[] = [];
      for await (const event of iterator) {
        events.push(event);
        // Stop after file-count to avoid needing to mock upload
        if (event.type === 'file-count') break;
      }

      const eventTypes = events.map(e => e.type);
      expect(eventTypes).toContain('hashes-calculated');
      expect(eventTypes).toContain('file-count');
    });

    it('should use archive when requested', async () => {
      mockPathExists.mockResolvedValueOnce(true);
      mockBuildFileTree.mockResolvedValueOnce({
        fileList: ['/test/path/.vercel/output/index.html'],
      });

      const mockFilesMap = new Map([
        [
          'tgz123',
          {
            names: ['/test/path/.vercel/source.tgz.part1'],
            data: Buffer.from('archive'),
            mode: 0o666,
          },
        ],
      ]);
      mockCreateTgzFiles.mockResolvedValueOnce(mockFilesMap);

      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'READY',
          aliasAssigned: true,
        })
      );

      const { continueDeployment } = await import('../src/continue');

      const iterator = continueDeployment({
        deploymentId: 'dpl_123',
        path: '/test/path',
        token: 'test-token',
        archive: 'tgz',
      });

      const events: any[] = [];
      for await (const event of iterator) {
        events.push(event);
      }

      expect(events.map(e => e.type)).toContain('hashes-calculated');
      expect(mockCreateTgzFiles).toHaveBeenCalledWith(
        '/test/path',
        ['/test/path/.vercel/output/index.html'],
        expect.any(Function),
        []
      );
      expect(mockHashes).not.toHaveBeenCalled();
      const body = JSON.parse(mockFetch.mock.calls[0][2].body as string);
      expect(body.files?.[0].file).toEqual('.vercel/source.tgz.part1');
    });

    it('should send provision.json separately when using archive', async () => {
      const testPath = '/test/path';
      const outputDir = join(testPath, '.vercel', 'output');
      const indexPath = join(outputDir, 'index.html');
      const provisionPath = join(outputDir, 'provision.json');

      mockPathExists.mockResolvedValueOnce(true);
      mockBuildFileTree.mockResolvedValueOnce({
        fileList: [indexPath, provisionPath],
      });

      const mockArchiveMap = new Map([
        [
          'tgz123',
          {
            names: [join(testPath, '.vercel/source.tgz.part1')],
            data: Buffer.from('archive'),
            mode: 0o666,
          },
        ],
      ]);
      mockCreateTgzFiles.mockResolvedValueOnce(mockArchiveMap);

      const provisionData = Buffer.from('{"resources":[]}');
      const provisionMap = new Map([
        [
          'prov456',
          {
            names: [provisionPath],
            data: provisionData,
            mode: 0o644,
          },
        ],
      ]);
      mockHashes.mockResolvedValueOnce(provisionMap);

      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'READY',
          aliasAssigned: true,
        })
      );

      const { continueDeployment } = await import('../src/continue');

      const iterator = continueDeployment({
        deploymentId: 'dpl_123',
        path: testPath,
        token: 'test-token',
        archive: 'tgz',
      });

      const events: any[] = [];
      for await (const event of iterator) {
        events.push(event);
      }

      // createTgzFiles should be called with provision.json in the exclude list
      expect(mockCreateTgzFiles).toHaveBeenCalledWith(
        testPath,
        [indexPath, provisionPath],
        expect.any(Function),
        [provisionPath]
      );

      // hashes should be called for the excluded provision.json, with the
      // deployment root so symlink targets are resolved against it
      expect(mockHashes).toHaveBeenCalledWith(
        [provisionPath],
        undefined,
        testPath
      );

      // The request body should contain both the archive and provision.json
      const body = JSON.parse(mockFetch.mock.calls[0][2].body as string);
      const fileNames = body.files.map((f: any) => f.file);
      expect(fileNames).toContain('.vercel/source.tgz.part1');
      expect(fileNames).toContain('.vercel/output/provision.json');
    });

    it('forwards noRetry to deployment status polling so 429 fails immediately', async () => {
      const testPath = '/test/path';
      const outputDir = join(testPath, '.vercel', 'output');
      const indexPath = join(outputDir, 'index.html');

      mockPathExists.mockResolvedValueOnce(true);
      mockBuildFileTree.mockResolvedValueOnce({ fileList: [indexPath] });
      mockHashes.mockResolvedValueOnce(
        new Map([
          [
            'sha1',
            {
              names: [indexPath],
              data: Buffer.from('ok'),
              mode: 0o644,
            },
          ],
        ])
      );

      // First call: POST /deployments/:id/continue returns BUILDING deployment
      mockFetch.mockResolvedValueOnce(
        mockResponse(200, {
          ...mockDeploymentResponse(),
          readyState: 'BUILDING',
          aliasAssigned: false,
        })
      );
      // Second call: GET deployment status returns 429 with Retry-After
      mockFetch.mockResolvedValueOnce({
        ok: false,
        status: 429,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'retry-after' ? '60' : null,
          entries: () => [][Symbol.iterator](),
        },
        json: vi.fn().mockResolvedValue({
          error: { code: 'rate_limited', message: 'Too many requests' },
        }),
      });

      const onRetryAfterWait = vi.fn();
      const { continueDeployment } = await import('../src/continue');

      const events: any[] = [];
      for await (const event of continueDeployment({
        deploymentId: 'dpl_123',
        path: testPath,
        token: 'test-token',
        noRetry: true,
        onRetryAfterWait,
      })) {
        events.push(event);
      }

      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(onRetryAfterWait).not.toHaveBeenCalled();
      expect(events.at(-1)).toEqual({
        type: 'error',
        payload: expect.objectContaining({
          code: 'deployment_status_unavailable',
          message:
            "Could not confirm the status of deployment dpl_123 because the Vercel API rate-limited the request. The deployment may still complete. Run 'vercel inspect dpl_123' to check its status.",
        }),
      });
    });
  });
});
