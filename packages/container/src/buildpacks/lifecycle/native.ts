import type { Span } from '@vercel/build-utils';
import { constants as fsConstants } from 'node:fs';
import {
  chmod,
  chown,
  copyFile,
  lchown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
} from 'node:fs/promises';
import { join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import type { RegistryCredentials } from '../../engines/types';
import { run } from '../../util';
import { vercelBuildpack } from '../distribution';
import type { BuildpackGroup } from '../registry';
import {
  CNB_PLATFORM_API,
  creatorExport,
  type CreatorExportTarget,
  lifecycleFailure,
  readReportDigest,
} from './lifecycle';

export const PREBUILT_STATIC_GROUP: BuildpackGroup = {
  runtime: 'prebuilt-static',
  buildpacks: [vercelBuildpack('prebuilt-static')],
};

// Hive mounts over these paths at runtime, and the lifecycle records the
// absolute app and layers paths in the exported image.
const HIVE_RUNTIME_MOUNTS = ['/tmp', '/opt/vercel'] as const;

export interface BuildUser {
  uid: number;
  gid: number;
  switchUser: boolean;
}

export interface NativeBuildUserDeps {
  getuid?: () => number;
  getgid?: () => number;
  readPasswd?: () => Promise<string>;
}

export function assertLinuxX64(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch
): void {
  if (platform !== 'linux' || arch !== 'x64') {
    throw new Error(
      `Executable image builds require Linux x64 (current platform: ${platform}/${arch}).`
    );
  }
}

export async function resolveNativeBuildUser(
  deps: NativeBuildUserDeps = {}
): Promise<BuildUser> {
  const uid = (deps.getuid ?? process.getuid)?.();
  const gid = (deps.getgid ?? process.getgid)?.();
  if (uid === undefined || gid === undefined) {
    throw new Error('The native CNB lifecycle requires Unix user IDs.');
  }
  if (uid !== 0 && gid !== 0) {
    return { uid, gid, switchUser: false };
  }
  if (uid !== 0) {
    throw new Error('The native CNB lifecycle cannot run with the root group.');
  }

  // The CNB detector and builder refuse to run as root; use the existing
  // nobody account rather than modifying accounts in the build container.
  const passwd = await (
    deps.readPasswd ?? (() => readFile('/etc/passwd', 'utf8'))
  )();
  const nobody = passwd
    .split('\n')
    .map(line => line.split(':'))
    .find(([name]) => name === 'nobody');
  const unprivilegedUid = Number(nobody?.[2]);
  const unprivilegedGid = Number(nobody?.[3]);
  if (
    !Number.isInteger(unprivilegedUid) ||
    !Number.isInteger(unprivilegedGid) ||
    unprivilegedUid <= 0 ||
    unprivilegedGid <= 0
  ) {
    throw new Error(
      'The native CNB lifecycle requires a non-root nobody account.'
    );
  }
  return { uid: unprivilegedUid, gid: unprivilegedGid, switchUser: true };
}

export async function resolveStagingParent(
  resolveRealpath: (path: string) => Promise<string> = realpath
): Promise<string> {
  const parent = await resolveRealpath('/var/tmp');
  if (
    HIVE_RUNTIME_MOUNTS.some(
      mount => parent === mount || parent.startsWith(`${mount}/`)
    )
  ) {
    throw new Error(
      `Cannot stage the native CNB image in ${parent}: Hive mounts over that path at runtime.`
    );
  }
  return parent;
}

export async function chownRecursive(
  rootPath: string,
  uid: number,
  gid: number
): Promise<void> {
  const stats = await lstat(rootPath);
  if (stats.isDirectory()) {
    for (const entry of await readdir(rootPath)) {
      await chownRecursive(join(rootPath, entry), uid, gid);
    }
  }
  await lchown(rootPath, uid, gid);
}

export async function verifyLaunchCommand(
  layersDir: string,
  executablePath: string
): Promise<void> {
  const metadata = parseToml(
    await readFile(join(layersDir, 'config', 'metadata.toml'), 'utf8')
  ) as {
    processes?: { type?: string; command?: string[]; direct?: boolean }[];
  };
  const valid = metadata.processes?.some(
    proc =>
      proc.type === 'web' &&
      proc.direct === true &&
      proc.command?.length === 1 &&
      (proc.command[0] === executablePath ||
        proc.command[0] === './user-server')
  );
  if (!valid) {
    throw new Error(
      'The prebuilt-static buildpack did not declare the staged user-server as its direct web process.'
    );
  }
}

export interface NativeLifecycleRunnerOptions {
  stagingParent: string;
  user: BuildUser;
  buildpack: BuildpackGroup;
  cnbDir: string;
  platformDir: string;
  orderFile: string;
  runImage: string;
  runCommand?: typeof run;
}

export interface NativePushParams {
  executablePath: string;
  imageRef: string;
  credentials: RegistryCredentials;
  span?: Span;
}

export interface NativeLayoutParams {
  executablePath: string;
  outputImageRef: string;
  layoutRoot: string;
  span?: Span;
}

/**
 * Runs the CNB `creator` directly as a child process against a prepared
 * lifecycle and buildpack installation.
 */
export class NativeLifecycleRunner {
  private readonly runCommand: typeof run;

  constructor(private readonly options: NativeLifecycleRunnerOptions) {
    this.runCommand = options.runCommand ?? run;
  }

  async runPush(params: NativePushParams): Promise<string> {
    return this.execute(
      params.executablePath,
      {
        kind: 'registry',
        imageRef: params.imageRef,
        credentials: params.credentials,
      },
      async reportFile => {
        const digest = readReportDigest(await readFile(reportFile, 'utf8'));
        if (!digest) {
          throw new Error('The CNB lifecycle did not report an image digest.');
        }
        return digest;
      },
      params.span
    );
  }

  async runLayout(params: NativeLayoutParams): Promise<void> {
    await this.execute(
      params.executablePath,
      {
        kind: 'oci-layout',
        imageRef: params.outputImageRef,
        layoutDir: params.layoutRoot,
      },
      async () => undefined,
      params.span
    );
  }

  /**
   * Runs the creator, then `readResult` while the creator's report still
   * exists, so a failure in either is reported as a lifecycle failure.
   */
  private async execute<T>(
    executablePath: string,
    target: CreatorExportTarget,
    readResult: (reportFile: string) => Promise<T>,
    span?: Span
  ): Promise<T> {
    const executableStats = await lstat(executablePath);
    if (!executableStats.isFile() || executableStats.size === 0) {
      throw new Error(
        'The prebuilt executable must be a nonempty regular file.'
      );
    }

    const { user, stagingParent, cnbDir, platformDir, orderFile, runImage } =
      this.options;
    const runRoot = await mkdtemp(join(stagingParent, 'vercel-cnb-native-'));
    try {
      if (user.switchUser) {
        await chmod(runRoot, 0o755);
      }
      const workPath = join(runRoot, 'workspace');
      const layers = join(runRoot, 'layers');
      const reportDir = join(runRoot, 'report');
      const home = join(runRoot, 'home');
      const temp = join(runRoot, 'tmp');
      const dirs = [workPath, layers, reportDir, home, temp];
      for (const dir of dirs) {
        await mkdir(dir, { mode: 0o700 });
      }

      // Stage the executable while every directory is still owned by the
      // current user, so the unprivileged build user cannot swap the path for
      // a symlink before the privileged copy, chmod, and chown below.
      const executable = join(workPath, 'user-server');
      await copyFile(executablePath, executable, fsConstants.COPYFILE_EXCL);
      const handle = await open(
        executable,
        fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW
      );
      try {
        await handle.chmod(0o755);
        if (user.switchUser) {
          await handle.chown(user.uid, user.gid);
        }
      } finally {
        await handle.close();
      }

      if (user.switchUser) {
        for (const dir of dirs) {
          await chown(dir, user.uid, user.gid);
        }
      }

      const lifecycleDir = join(cnbDir, 'lifecycle');
      const reportFile = join(reportDir, 'report.toml');
      const { args: exportArgs, env: exportEnv } = creatorExport(target);
      const args = [
        `-app=${workPath}`,
        `-layers=${layers}`,
        `-buildpacks=${join(cnbDir, 'buildpacks')}`,
        `-platform=${platformDir}`,
        `-order=${orderFile}`,
        `-launcher=${join(lifecycleDir, 'launcher')}`,
        `-launcher-sbom=${lifecycleDir}`,
        `-uid=${user.uid}`,
        `-gid=${user.gid}`,
        `-run-image=${runImage}`,
        `-report=${reportFile}`,
        '-skip-restore',
        ...exportArgs,
      ];
      const env: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        HOME: home,
        TMPDIR: temp,
        ...(target.kind === 'registry' && { DOCKER_CONFIG: home }),
        CNB_PLATFORM_API,
        ...exportEnv,
      };

      try {
        await this.runCommand(join(lifecycleDir, 'creator'), args, {
          cwd: workPath,
          ...(user.switchUser && { uid: user.uid, gid: user.gid }),
          env,
        });
        await verifyLaunchCommand(layers, executable);
        return await readResult(reportFile);
      } catch (error) {
        throw lifecycleFailure(error, {
          buildpack: this.options.buildpack,
          via: 'native lifecycle',
          workPath,
          span,
        });
      }
    } finally {
      await rm(runRoot, { recursive: true, force: true });
    }
  }
}
