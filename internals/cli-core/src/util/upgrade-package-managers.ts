import { dirname, join } from 'path';

export type PackageManagerName = 'npm' | 'pnpm' | 'yarn' | 'bun';

export interface UpgradePackageManager {
  metadataArgs(specifier: string): string[];
  installArgs(specifier: string): string[];
  /** Empty means unsupported; callers must reject an explicit bypass request. */
  releaseAgeBypassArgs: string[];
  /**
   * Settings for every command that update detection and installation
   * start. They turn off each documented way for a file outside the install
   * to name the program or the code that runs. The working directory covers
   * the files that have no setting, such as the plugins of a `.yarnrc.yml`:
   * it is private to the user.
   */
  env: Record<string, string>;
  globalDetection: {
    args: string[] | ((pkg: string) => string[]);
    packageDir?: (output: string, pkg: string) => string | undefined;
    /** For managers that expose a binary directory instead of a package root. */
    binaryNames?: string[];
    /**
     * Files the manager writes where it installs packages, for the
     * `node_modules` directory that holds an install. They tell which manager
     * installed it without running one.
     */
    installMarkers: (nodeModules: string) => string[];
  };
}

const sharedEnv = {
  // Corepack starts the release that `packageManager` in the nearest
  // package.json names. With this setting it does not read that file.
  COREPACK_ENABLE_PROJECT_SPEC: '0',
  // npm, pnpm, Yarn, and corepack load compiled code from a folder with a
  // known name in the temporary directory, which other users can create.
  NODE_DISABLE_COMPILE_CACHE: '1',
  DISABLE_V8_COMPILE_CACHE: '1',
};

const packageManagers: Record<PackageManagerName, UpgradePackageManager> = {
  npm: {
    metadataArgs: specifier => [
      'view',
      specifier,
      'version',
      '--json',
      '--global',
    ],
    installArgs: specifier => ['i', '-g', specifier],
    releaseAgeBypassArgs: ['--min-release-age=0'],
    env: sharedEnv,
    globalDetection: {
      args: ['root', '-g'],
      packageDir: (root, pkg) => join(root, pkg),
      installMarkers: nodeModules => [join(nodeModules, '.package-lock.json')],
    },
  },
  pnpm: {
    metadataArgs: specifier => ['view', specifier, 'version', '--json'],
    installArgs: specifier => ['i', '-g', specifier],
    releaseAgeBypassArgs: ['--config.minimumReleaseAge=0'],
    env: {
      ...sharedEnv,
      // pnpm 10 downloads and runs the pnpm that `packageManager` in the
      // nearest package.json names. pnpm 11 and later read another setting.
      npm_config_manage_package_manager_versions: 'false',
      pnpm_config_pm_on_fail: 'ignore',
    },
    globalDetection: {
      args: pkg => ['list', '-g', pkg, '--depth=0', '--json'],
      packageDir: (output, pkg) => {
        try {
          const projects = JSON.parse(output);
          const project = Array.isArray(projects) ? projects[0] : projects;
          const path = project?.dependencies?.[pkg]?.path;
          return typeof path === 'string' ? path : undefined;
        } catch {
          return undefined;
        }
      },
      installMarkers: nodeModules => [join(nodeModules, '.modules.yaml')],
    },
  },
  yarn: {
    metadataArgs: specifier => [
      'info',
      specifier.endsWith('@latest')
        ? specifier.slice(0, -'@latest'.length)
        : specifier,
      'version',
      '--json',
    ],
    installArgs: specifier => ['global', 'add', specifier],
    releaseAgeBypassArgs: [],
    env: {
      ...sharedEnv,
      // Yarn runs the file that `yarn-path` or `yarnPath` names.
      YARN_IGNORE_PATH: '1',
      // Yarn 1 stops when the nearest package.json names another manager.
      SKIP_YARN_COREPACK_CHECK: '1',
    },
    globalDetection: {
      args: ['--silent', 'global', 'dir'],
      packageDir: (root, pkg) => join(root, 'node_modules', pkg),
      installMarkers: nodeModules => [join(nodeModules, '.yarn-integrity')],
    },
  },
  bun: {
    metadataArgs: specifier => [
      'info',
      specifier,
      'version',
      '--json',
      '--global',
    ],
    installArgs: specifier => ['add', '-g', specifier],
    releaseAgeBypassArgs: [],
    env: sharedEnv,
    globalDetection: {
      args: ['pm', 'bin', '-g'],
      binaryNames: ['vercel', 'vc'],
      installMarkers: nodeModules => [
        join(dirname(nodeModules), 'bun.lock'),
        join(dirname(nodeModules), 'bun.lockb'),
      ],
    },
  },
};

export function getUpgradePackageManager(
  name: PackageManagerName
): UpgradePackageManager {
  return packageManagers[name];
}
