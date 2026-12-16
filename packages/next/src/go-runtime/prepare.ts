import {
  compareGoVersions,
  createGo,
  findGoModPath,
  GoWrapper,
  localCacheDir,
  parseGoModVersion,
  selectGoVersion,
} from '@vercel/go/dist/toolchain';
import { glob, type Env } from '@vercel/build-utils';
import execa from 'execa';
import { mkdirp, mkdtemp, readFile, remove, stat, writeFile } from 'fs-extra';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { materializeGoCache, prepareGoBuildCache } from './cache';

const MINIMUM_GO_VERSION = '1.24.0';

/**
 * Prepare dependencies before Next starts its offline Go compilation. Adapter
 * build outputs arrive after compilation, so they cannot supply this discovery.
 * Match Next's active app directory and ignore private source directories.
 */
async function findGoRoutes(entryPath: string): Promise<string[]> {
  let appDirectory = 'src/app';
  try {
    if ((await stat(join(entryPath, 'app'))).isDirectory()) {
      appDirectory = 'app';
    }
  } catch (error: unknown) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
  }
  const routes = Object.keys(
    await glob(`${appDirectory}/**/route.go`, entryPath)
  );
  // Host preparation must also run for a proxy-only application. Next owns
  // convention placement/conflicts; include both possible root locations here.
  for (const proxy of ['proxy.go', 'src/proxy.go']) {
    try {
      if ((await stat(join(entryPath, proxy))).isFile()) routes.push(proxy);
    } catch (error: unknown) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error;
    }
  }
  return routes.filter(
    route =>
      !route
        .split(/[\\/]/)
        .slice(0, -1)
        .some(part => part.startsWith('_'))
  );
}

/** The Next compiler owns route discovery; this only gates host preparation. */
export async function hasGoRoutes(entryPath: string): Promise<boolean> {
  return (await findGoRoutes(entryPath)).length > 0;
}

/**
 * Install the toolchain and populate the module cache while network access is
 * available. Turbopack remains responsible for all Go compilation.
 */
export async function prepareGoBuild({
  entryPath,
  env,
  isAdapterEnabled,
}: {
  entryPath: string;
  env: Env;
  isAdapterEnabled: boolean;
}): Promise<Env | undefined> {
  if (!isAdapterEnabled) return undefined;
  const routes = await findGoRoutes(entryPath);
  if (routes.length === 0) return undefined;

  const modules = new Set<string>();
  for (const route of routes) {
    const goMod = await findGoModPath(
      dirname(join(entryPath, route)),
      entryPath
    );
    if (!goMod) {
      throw new Error(
        `Go entrypoint ${route} requires a go.mod within the Next.js project.`
      );
    }
    modules.add(dirname(goMod));
  }

  // One Turbopack process compiles all routes with the same toolchain. Select
  // the greatest requirement among the modules rather than the last route's.
  let selectedModule = '';
  let selectedVersion = '';
  for (const modulePath of modules) {
    const versions = parseGoModVersion(
      await readFile(join(modulePath, 'go.mod'), 'utf8')
    );
    const version = selectGoVersion(versions);
    if (
      versions?.toolchain &&
      compareGoVersions(version, MINIMUM_GO_VERSION) < 0
    ) {
      throw new Error(
        `Go ${version} is pinned by ${join(modulePath, 'go.mod')}; Next.js Go routes require Go ${MINIMUM_GO_VERSION} or newer.`
      );
    }
    if (!selectedModule || compareGoVersions(version, selectedVersion) > 0) {
      selectedModule = modulePath;
      selectedVersion = version;
    }
  }

  const go = await createGo({
    modulePath: selectedModule,
    workPath: entryPath,
    minimumVersion: MINIMUM_GO_VERSION,
    opts: {
      cwd: selectedModule,
      env: { ...env, GOENV: 'off', GOTOOLCHAIN: 'local', GOWORK: 'off' },
    },
  });
  const goEnv = go.getEnv();
  // createGo supplies these for cached installs. A system Go installation also
  // needs project-local caches so prepareCache can persist its dependencies.
  const cacheDir = join(entryPath, localCacheDir);
  goEnv.GOMODCACHE = join(cacheDir, 'pkg/mod');
  goEnv.GOCACHE = await prepareGoBuildCache(entryPath);
  await Promise.all([mkdirp(goEnv.GOMODCACHE), mkdirp(goEnv.GOCACHE)]);

  // GIT_CREDENTIALS is the existing Go builder contract. Keep its credential
  // file outside the upload/cache trees and scope Git configuration to commands.
  let credentialsDir: string | undefined;
  const moduleEnv = { ...goEnv };
  try {
    if (goEnv.GIT_CREDENTIALS) {
      credentialsDir = await mkdtemp(join(tmpdir(), 'vercel-next-go-git-'));
      const credentialsFile = join(credentialsDir, 'credentials');
      await writeFile(credentialsFile, goEnv.GIT_CREDENTIALS, { mode: 0o600 });
      const count = Number(moduleEnv.GIT_CONFIG_COUNT || 0);
      moduleEnv.GIT_CONFIG_COUNT = String(count + 1);
      moduleEnv[`GIT_CONFIG_KEY_${count}`] = 'credential.helper';
      moduleEnv[`GIT_CONFIG_VALUE_${count}`] =
        `store --file='${credentialsFile.replace(/'/g, "'\\''")}'`;
    }
    for (const modulePath of modules) {
      const moduleGo = new GoWrapper(
        moduleEnv,
        { cwd: modulePath },
        go.resolvedVersion,
        go.versionSource
      );
      await moduleGo.downloadModules();
      await moduleGo.verifyModules();
    }
  } finally {
    if (credentialsDir) await remove(credentialsDir);
  }

  // Cached SDKs initially link to a shared installation. Materialize them only
  // after dependency commands finish, before the compiler canonicalizes SDK and
  // module paths, so cold and restored builds use the same project-local paths.
  await materializeGoCache(entryPath);

  // An absolute path makes the compiler use exactly the toolchain we prepared,
  // including when the original build environment supplied TURBOPACK_GO.
  const { stdout: goroot } = await execa('go', ['env', 'GOROOT'], {
    cwd: selectedModule,
    env: goEnv,
    extendEnv: false,
  });
  goEnv.GOROOT = goroot.trim();
  goEnv.TURBOPACK_GO = join(
    goEnv.GOROOT,
    'bin',
    process.platform === 'win32' ? 'go.exe' : 'go'
  );
  return goEnv;
}
