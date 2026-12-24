import { registerSerializationClass } from '@workflow/core/class-serialization';
import {
  dehydrateStepReturnValue,
  hydrateStepReturnValue,
} from '@workflow/core/serialization';
import { WORKFLOW_DESERIALIZE, WORKFLOW_SERIALIZE } from '@workflow/serde';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Drive, DriveMetadata } from '../../src/index.js';

// Undici 8 requires Node.js >=22.19.0 and fails to load on Node.js 20.
const isNode20 = process.versions.node.startsWith('20.');

vi.mock('undici', async importOriginal => ({
  ...(await importOriginal<typeof import('undici')>()),
  fetch: vi.fn(),
}));

describe.skipIf(isNode20)('Drive serialization', () => {
  let Drive: typeof import('../../src/index.js').Drive;
  let APIClient: typeof import('../../src/api-client').APIClient;
  let undiciFetch: typeof import('undici').fetch;

  beforeAll(async () => {
    ({ fetch: undiciFetch } = await import('undici'));
    ({ APIClient } = await import('../../src/api-client'));
    ({ Drive } = await import('../../src/index.js'));
  });

  const mockDriveMetadata: DriveMetadata = {
    id: 'drive_test123',
    name: 'workspace',
    projectId: 'proj_test',
    region: 'sfo1',
    maxSizeBytes: 1073741824,
    currentSessionId: 'sess_test123',
    currentSandboxName: 'test-sandbox',
    createdAt: 1775650621392,
    updatedAt: 1775650621393,
  };

  const createMockDrive = (
    metadata: DriveMetadata = mockDriveMetadata
  ): Drive => {
    const client = new APIClient({
      teamId: 'team_test',
      token: 'test_token',
    });

    return new Drive({
      client,
      drive: metadata,
      projectId: 'proj_test',
    });
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(undiciFetch).mockReset();
  });

  it('serializes metadata without the API client or credentials', () => {
    const serialized = Drive[WORKFLOW_SERIALIZE](createMockDrive());

    expect(serialized).toEqual({
      drive: mockDriveMetadata,
      projectId: 'proj_test',
    });
    expect(JSON.stringify(serialized)).not.toContain('token');
  });

  describe('WORKFLOW_DESERIALIZE', () => {
    it('forks a deserialized drive with new credentials and its saved project', async () => {
      vi.resetModules();
      const { Drive: FreshDrive } = await import('../../src/drive');
      const credentials = await import('../../src/utils/get-credentials');
      vi.spyOn(credentials, 'getCredentials').mockResolvedValue({
        token: 'fresh-token',
        teamId: 'team_test',
        projectId: 'proj_other',
      });
      const mockFetch = vi.fn<typeof fetch>(
        async () =>
          new Response(
            JSON.stringify({
              drive: {
                ...mockDriveMetadata,
                id: 'drive_fork',
                name: 'workspace-fork',
                parentDriveId: 'drive_test123',
                rootDriveId: 'drive_test123',
              },
            }),
            { status: 201, headers: { 'content-type': 'application/json' } }
          )
      );
      vi.mocked(undiciFetch).mockImplementation(
        mockFetch as typeof undiciFetch
      );
      const drive = FreshDrive[WORKFLOW_DESERIALIZE]({
        drive: mockDriveMetadata,
        projectId: 'proj_test',
      });

      const forkedDrive = await drive.fork({ name: 'workspace-fork' });

      expect(forkedDrive.name).toBe('workspace-fork');
      expect(forkedDrive.parentDriveId).toBe('drive_test123');
      expect(forkedDrive.rootDriveId).toBe('drive_test123');
      expect(forkedDrive.projectId).toBe('proj_test');
      const [url, init] = mockFetch.mock.calls[0];
      expect(new URL(String(url)).searchParams.get('projectId')).toBe(
        'proj_test'
      );
      expect(new Headers(init?.headers).get('authorization')).toBe(
        'Bearer fresh-token'
      );
    });

    it('preserves fork lineage through serialization', () => {
      const drive = createMockDrive({
        ...mockDriveMetadata,
        parentDriveId: 'drive_parent',
        rootDriveId: 'drive_root',
      });

      const result = Drive[WORKFLOW_DESERIALIZE](
        Drive[WORKFLOW_SERIALIZE](drive)
      );

      expect(result.parentDriveId).toBe('drive_parent');
      expect(result.rootDriveId).toBe('drive_root');
    });

    it('reconstructs a metadata-backed instance', () => {
      const drive = createMockDrive();
      const serialized = Drive[WORKFLOW_SERIALIZE](drive);

      const result = Drive[WORKFLOW_DESERIALIZE](serialized);

      expect(result.driveId).toBe('drive_test123');
      expect(result.name).toBe('workspace');
      expect(result.projectId).toBe('proj_test');
      expect(result.region).toBe('sfo1');
      expect(result.maxSize).toBe(1073741824);
      expect(result.currentSessionId).toBe('sess_test123');
      expect(result.currentSandboxName).toBe('test-sandbox');
      expect(result.createdAt).toEqual(new Date(1775650621392));
      expect(result.updatedAt).toEqual(new Date(1775650621393));
    });

    it('uses the default region for legacy metadata', () => {
      const legacyDriveMetadata = { ...mockDriveMetadata };
      delete (legacyDriveMetadata as Partial<DriveMetadata>).region;

      const result = Drive[WORKFLOW_DESERIALIZE]({
        drive: legacyDriveMetadata,
        projectId: 'proj_test',
      });

      expect(result.region).toBe('iad1');
    });

    it('does not require global credentials just to deserialize and read metadata', async () => {
      vi.resetModules();
      const { Drive: FreshDrive } = await import('../../src/drive');

      const deserialized = FreshDrive[WORKFLOW_DESERIALIZE]({
        drive: mockDriveMetadata,
        projectId: 'proj_test',
      }) as Drive;

      expect(deserialized.name).toBe('workspace');
      expect(deserialized.maxSize).toBe(1073741824);
    });
  });

  describe('workflow runtime integration', () => {
    it('survives a step boundary roundtrip', async () => {
      registerSerializationClass('Drive', Drive);

      const drive = createMockDrive();

      const dehydrated = await dehydrateStepReturnValue(
        drive,
        'run_123',
        undefined
      );
      const rehydrated = await hydrateStepReturnValue(
        dehydrated,
        'run_123',
        undefined
      );

      expect(rehydrated).toBeInstanceOf(Drive);
      expect(rehydrated.driveId).toBe('drive_test123');
      expect(rehydrated.name).toBe('workspace');
      expect(rehydrated.maxSize).toBe(1073741824);
    });

    it.each([
      'toArray',
      'pages',
      'items',
    ])('paginates with %s across serialized page steps', async iteration => {
      registerSerializationClass('Drive', Drive);
      const mockFetch = vi.fn<typeof fetch>(async input => {
        const cursor = new URL(String(input)).searchParams.get('cursor');
        return new Response(
          JSON.stringify({
            drives: [
              {
                ...mockDriveMetadata,
                name: cursor === 'next-page' ? 'cache' : 'workspace',
              },
            ],
            pagination: {
              count: 1,
              next: cursor === 'next-page' ? null : 'next-page',
            },
          }),
          { headers: { 'content-type': 'application/json' } }
        );
      });
      vi.mocked(undiciFetch).mockImplementation(
        mockFetch as typeof undiciFetch
      );
      const pageSteps = Drive as unknown as {
        listPage(params?: Parameters<typeof Drive.list>[0]): Promise<{
          drives: Drive[];
          pagination: { count: number; next: string | null };
        }>;
      };
      const listPage = pageSteps.listPage.bind(Drive);
      const pageStep = vi
        .spyOn(pageSteps, 'listPage')
        .mockImplementation(async params => {
          const page = await listPage(params);
          const serialized = await dehydrateStepReturnValue(
            page,
            'run_123',
            undefined
          );
          return hydrateStepReturnValue(serialized, 'run_123', undefined);
        });

      const result = await Drive.list({
        token: 'test_token',
        teamId: 'team_test',
        projectId: 'proj_test',
        limit: 1,
        sortBy: 'name',
        cursor: 'first-page',
      });

      expect(result.drives[0]).toBeInstanceOf(Drive);
      expect(result.drives[0].projectId).toBe('proj_test');
      expect(pageStep).toHaveBeenCalledTimes(1);
      const names: string[] = [];
      if (iteration === 'toArray') {
        names.push(...(await result.toArray()).map(drive => drive.name));
      } else if (iteration === 'pages') {
        for await (const page of result.pages()) {
          names.push(...page.drives.map(drive => drive.name));
        }
      } else {
        for await (const drive of result) {
          names.push(drive.name);
        }
      }

      expect(names).toEqual(['workspace', 'cache']);
      expect(pageStep).toHaveBeenCalledTimes(2);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      for (const [index, [url]] of mockFetch.mock.calls.entries()) {
        const query = new URL(String(url)).searchParams;
        expect(query.get('cursor')).toBe(
          index === 0 ? 'first-page' : 'next-page'
        );
        expect(query.get('limit')).toBe('1');
        expect(query.get('sortBy')).toBe('name');
        expect(query.get('teamId')).toBe('team_test');
        expect(query.get('projectId')).toBe('proj_test');
      }
    });
  });
});
