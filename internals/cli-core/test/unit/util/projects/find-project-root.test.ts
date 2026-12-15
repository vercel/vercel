import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { vol, type fs } from 'memfs';
import {
  findProjectRoot,
  resolveProjectCwd,
} from '../../../../src/util/projects/find-project-root';
import {
  isExperimentalServicesEnabled,
  loadStaticVercelConfig,
  tryDetectServices,
} from '../../../../src/util/projects/detect-services';

vi.mock('fs/promises', async () => {
  const memfs: { fs: typeof fs } = await vi.importActual('memfs');
  return memfs.fs.promises;
});

vi.mock('fs-extra', async () => {
  const memfs: { fs: typeof fs } = await vi.importActual('memfs');
  return {
    pathExists: async (path: string) => {
      try {
        memfs.fs.statSync(path);
        return true;
      } catch {
        return false;
      }
    },
  };
});

vi.mock('../../../../src/util/projects/detect-services', () => ({
  isExperimentalServicesEnabled: vi.fn(async () => false),
  loadStaticVercelConfig: vi.fn(async () => null),
  tryDetectServices: vi.fn(async () => null),
}));

describe('findProjectRoot', () => {
  beforeEach(() => {
    vol.reset();
  });

  afterEach(() => {
    vol.reset();
  });

  it('should find project root with .vercel directory', async () => {
    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await findProjectRoot('/project/services/api');

    expect(result).toBe('/project');
  });

  it('should find project root with vercel.json', async () => {
    vol.fromJSON({
      '/project/vercel.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await findProjectRoot('/project/services/api');

    expect(result).toBe('/project');
  });

  it('should return .git-only root', async () => {
    vol.fromJSON({
      '/monorepo/.git/config': '',
      '/monorepo/apps/my-app/package.json': '{}',
    });

    const result = await findProjectRoot('/monorepo/apps/my-app');

    expect(result).toBe('/monorepo');
  });

  it('should skip the starting directory', async () => {
    // Even if startDir has .vercel, we should look for a parent
    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/services/api/.vercel/project.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await findProjectRoot('/project/services/api');

    expect(result).toBe('/project');
  });

  it('should return null when no project root is found', async () => {
    vol.fromJSON({
      '/some/deep/path/package.json': '{}',
    });

    const result = await findProjectRoot('/some/deep/path');

    expect(result).toBe(null);
  });
});

describe('resolveProjectCwd', () => {
  const mockedIsEnabled = vi.mocked(isExperimentalServicesEnabled);
  const mockedLoadStatic = vi.mocked(loadStaticVercelConfig);
  const mockedTryDetect = vi.mocked(tryDetectServices);

  beforeEach(() => {
    vol.reset();
    mockedIsEnabled.mockResolvedValue(false);
    mockedLoadStatic.mockResolvedValue(null);
    mockedTryDetect.mockResolvedValue(null);
  });

  afterEach(() => {
    vol.reset();
  });

  it('should return cwd unchanged when feature flag is off', async () => {
    mockedIsEnabled.mockResolvedValue(false);

    const result = await resolveProjectCwd('/project/services/api');

    expect(result).toBe('/project/services/api');
  });

  it('should return project root when flag is on and services detected', async () => {
    mockedIsEnabled.mockResolvedValue(true);
    mockedTryDetect.mockResolvedValue({
      services: [{ name: 'api', slug: 'api', directory: 'services/api' }],
    } as any);

    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await resolveProjectCwd('/project/services/api');

    expect(result).toBe('/project');
  });

  it('should pass static config to services detection', async () => {
    const staticConfig = { services: { api: { root: 'services/api' } } };
    mockedLoadStatic.mockResolvedValue(staticConfig as any);
    mockedIsEnabled.mockResolvedValue(true);
    mockedTryDetect.mockResolvedValue({
      services: [{ name: 'api', slug: 'api', directory: 'services/api' }],
    } as any);

    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/vercel.ts': 'export default {};',
      '/project/services/api/package.json': '{}',
    });

    const result = await resolveProjectCwd('/project/services/api');

    expect(result).toBe('/project');
    expect(mockedLoadStatic).toHaveBeenCalledWith('/project');
    expect(mockedIsEnabled).toHaveBeenCalledWith('/project', {
      allowConfigExecution: true,
      config: staticConfig,
    });
    expect(mockedTryDetect).toHaveBeenCalledWith('/project', staticConfig, {
      allowConfigExecution: true,
    });
  });

  it('should return original cwd when flag is on but no services found', async () => {
    mockedIsEnabled.mockResolvedValue(true);
    mockedTryDetect.mockResolvedValue({
      services: [],
    } as any);

    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await resolveProjectCwd('/project/services/api');

    expect(result).toBe('/project/services/api');
  });

  it('should return original cwd when no project root found', async () => {
    mockedIsEnabled.mockResolvedValue(true);

    vol.fromJSON({
      '/some/deep/path/package.json': '{}',
    });

    const result = await resolveProjectCwd('/some/deep/path');

    expect(result).toBe('/some/deep/path');
  });

  it('should forward allowConfigExecution to the services checks', async () => {
    mockedIsEnabled.mockResolvedValue(true);
    mockedTryDetect.mockResolvedValue({
      services: [{ name: 'api', slug: 'api', directory: 'services/api' }],
    } as any);

    vol.fromJSON({
      '/project/.vercel/project.json': '{}',
      '/project/services/api/package.json': '{}',
    });

    const result = await resolveProjectCwd('/project/services/api', {
      allowConfigExecution: false,
    });

    expect(result).toBe('/project');
    expect(mockedIsEnabled).toHaveBeenCalledWith('/project', {
      allowConfigExecution: false,
      config: null,
    });
    expect(mockedTryDetect).toHaveBeenCalledWith('/project', null, {
      allowConfigExecution: false,
    });
  });
});
