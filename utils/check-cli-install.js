// Check a CLI package as a consumer installs it, outside the workspace and
// without its lockfile, overrides, caches, or npm configuration: the install
// emits no dependency warnings, and the installed `vercel` runs. Release
// acceptance (.github/workflows/test-native-npm-release.yml) runs this on
// macOS and Linux against the published version.
//
// On macOS, Linux and Windows it also checks that the install left out
// @vercel/cli-support and that `vercel` runs the installed native package: the
// launcher's test-only download switch is off, so a missing one fails.
//
// <package> is an install spec (`vercel@<version>`) or a local tarball.
// --dependencies-only checks only that the package's dependency tree installs
// cleanly, without running it: for @vercel/cli-support, whose `os` field
// leaves out macOS, Linux and Windows. It installs a copy of the package
// without that field rather than passing --force, which would also turn off
// npm's engine check, so the Node.js matrix still catches a dependency that
// needs a newer Node.js.
//
// Usage: node utils/check-cli-install.js <npm|pnpm> <manager-js> <package> [--dependencies-only]
const { execFile } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { delimiter, dirname, join } = require('node:path');
const { promisify, stripVTControlCharacters } = require('node:util');

const exec = promisify(execFile);

function installWarnings({ stdout = '', stderr = '' }) {
  return stripVTControlCharacters(`${stdout}\n${stderr}`)
    .split(/\r?\n/)
    .filter(line =>
      /\bnpm\s+warn\s+deprecated\b|\bWARN\s+(?:\d+\s+)?deprecated\b|\b(?:EBADENGINE|ERR_PNPM_UNSUPPORTED_ENGINE)\b|\bUnsupported engine\b/i.test(
        line
      )
    );
}

const USAGE =
  'Usage: node utils/check-cli-install.js <npm|pnpm> <manager-js> <package> [--dependencies-only]';

// A local tarball is installed by its real path; anything else is a spec.
async function resolveSpec(spec) {
  const file = await stat(spec).catch(() => null);
  return file?.isFile() ? realpath(spec) : spec;
}

/**
 * A tarball of `spec` (a local tarball or `name@version` on npm) without its
 * `os` field, written under `directory`, for installing on an OS the field
 * leaves out. The registry tarball is checked against its sha512.
 */
async function withoutOsField(
  spec,
  directory,
  { run = exec, fetchImpl = fetch } = {}
) {
  await mkdir(directory, { recursive: true });
  let tarball = spec;
  if (!(await stat(spec).catch(() => null))?.isFile()) {
    const at = spec.lastIndexOf('@');
    if (at <= 0) throw new Error(`Expected name@version, got ${spec}`);
    const name = spec.slice(0, at);
    const version = spec.slice(at + 1);
    const metadata = await fetchImpl(
      `https://registry.npmjs.org/${name.replace('/', '%2f')}/${encodeURIComponent(version)}`
    );
    if (!metadata.ok) {
      throw new Error(`npm has no ${spec} (HTTP ${metadata.status})`);
    }
    const { dist } = await metadata.json();
    const response = await fetchImpl(dist.tarball);
    if (!response.ok) {
      throw new Error(`Couldn't download ${spec} (HTTP ${response.status})`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    const integrity = `sha512-${createHash('sha512').update(bytes).digest('base64')}`;
    if (integrity !== dist.integrity) {
      throw new Error(`${spec} doesn't match its registry integrity`);
    }
    tarball = join(directory, 'original.tgz');
    await writeFile(tarball, bytes);
  }
  await run('tar', ['-xzf', tarball, '-C', directory]);
  const manifestPath = join(directory, 'package', 'package.json');
  const { os: _os, ...manifest } = JSON.parse(
    await readFile(manifestPath, 'utf8')
  );
  await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const output = join(directory, 'without-os.tgz');
  await run('tar', ['-czf', output, '-C', directory, 'package'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  });
  return output;
}

// Operating systems with native binaries, where @vercel/cli-support's `os`
// field keeps it out of the install.
const NATIVE_OSES = ['darwin', 'linux', 'win32'];

/**
 * The first `node_modules/<name>` directory below `root`, without following
 * symlinks: where npm or pnpm installed the package, if anywhere.
 */
async function findInstalled(root, name) {
  const [scope, base] = name.split('/');
  const queue = [root];
  while (queue.length) {
    const dir = queue.shift();
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const path = join(dir, entry.name);
      if (
        entry.name === base &&
        dirname(path).endsWith(join('node_modules', scope))
      ) {
        return path;
      }
      queue.push(path);
    }
  }
  return undefined;
}

async function checkCliInstall({
  manager,
  executable,
  spec,
  dependenciesOnly = false,
  run = exec,
  log = console.log,
  prepareWithoutOs = withoutOsField,
  platform = process.platform,
}) {
  if (!['npm', 'pnpm'].includes(manager) || !executable || !spec) {
    throw new Error(USAGE);
  }
  executable = await realpath(executable);
  spec = await resolveSpec(spec);
  const root = await realpath(await mkdtemp(join(tmpdir(), 'vercel-install-')));
  try {
    const home = join(root, 'home');
    const cwd = join(root, 'project');
    const prefix = join(root, 'prefix');
    const bin = manager === 'npm' ? join(prefix, 'bin') : join(root, 'bin');
    const temporary = join(root, 'tmp');
    const userconfig = join(home, '.npmrc');
    const globalconfig = join(root, 'global.npmrc');
    await Promise.all(
      [home, cwd, bin, temporary].map(path => mkdir(path, { recursive: true }))
    );
    await writeFile(userconfig, '');
    await writeFile(
      globalconfig,
      [
        'registry=https://registry.npmjs.org/',
        'audit=false',
        'fund=false',
        'update-notifier=false',
        // npm rejects incompatible engines even without a warning. Keep its
        // check mandatory: pnpm does not enforce this for every tarball install.
        'engine-strict=true',
        ...(manager === 'pnpm'
          ? [
              `store-dir=${join(root, 'store')}`,
              `cache-dir=${join(root, 'pnpm-cache')}`,
              `global-dir=${join(root, 'pnpm-global')}`,
              `global-bin-dir=${bin}`,
            ]
          : ['loglevel=warn']),
        '',
      ].join('\n')
    );
    const env = {
      // Do not inherit npm_config_*, auth tokens, NODE_OPTIONS, or shared caches.
      PATH: [bin, dirname(process.execPath), process.env.PATH]
        .filter(Boolean)
        .join(delimiter),
      HOME: home,
      XDG_CONFIG_HOME: join(root, 'config'),
      XDG_CACHE_HOME: join(root, 'cache'),
      XDG_DATA_HOME: join(root, 'data'),
      XDG_STATE_HOME: join(root, 'state'),
      TMPDIR: temporary,
      TMP: temporary,
      TEMP: temporary,
      CI: '1',
      NO_COLOR: '1',
      NO_UPDATE_NOTIFIER: '1',
      VERCEL_TELEMETRY_DISABLED: '1',
      npm_config_userconfig: userconfig,
      npm_config_globalconfig: globalconfig,
      npm_config_prefix: prefix,
      npm_config_cache: join(root, 'npm-cache'),
      PNPM_HOME: bin,
      COREPACK_ENABLE_NETWORK: '0',
      COREPACK_ENABLE_PROJECT_SPEC: '0',
    };
    const options = {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 300_000,
      maxBuffer: 10 * 1024 * 1024,
    };
    const target = dependenciesOnly
      ? await prepareWithoutOs(spec, join(root, 'without-os'))
      : spec;
    const install = await run(
      process.execPath,
      [
        executable,
        manager === 'npm' ? 'install' : 'add',
        '--global',
        target,
        ...(manager === 'pnpm' ? ['--reporter=append-only'] : []),
      ],
      options
    );
    log(`${install.stdout}\n${install.stderr}`.trim());
    const warnings = installWarnings(install);
    if (warnings.length) {
      throw new Error(
        `${manager} install emitted dependency warnings:\n${warnings.join('\n')}`
      );
    }
    if (dependenciesOnly) {
      log(`${manager} clean install of ${spec} passed on ${process.version}`);
      return;
    }
    if (NATIVE_OSES.includes(platform)) {
      const cliSupport = await findInstalled(root, '@vercel/cli-support');
      if (cliSupport) {
        throw new Error(
          `${manager} installed @vercel/cli-support on ${platform} (${cliSupport}); its \`os\` field should leave it out`
        );
      }
    }
    // Exercise the installed launcher rather than the source checkout. It must
    // run the native package the install put in place: with the test-only
    // download switch off, a missing one fails instead of downloading.
    const version = await run(join(bin, 'vercel'), ['--version'], {
      ...options,
      env: { ...env, __VERCEL_NATIVE_DOWNLOAD: '0' },
    });
    if (!`${version.stdout}${version.stderr}`.trim()) {
      throw new Error('Installed vercel --version returned no output');
    }
    log(`${version.stdout}\n${version.stderr}`.trim());
    log(
      `${manager} clean install and vercel --version passed on ${process.version}`
    );
  } catch (error) {
    // execFile rejects on nonzero exits/timeouts, but its message can omit stdout.
    // Preserve both streams so CI shows pnpm errors as well as npm errors.
    const diagnostics = [error.stdout, error.stderr].filter(
      output => output && !error.message.includes(output.trim())
    );
    throw new Error([error.message, ...diagnostics].join('\n'), {
      cause: error,
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

module.exports = {
  checkCliInstall,
  findInstalled,
  installWarnings,
  withoutOsField,
};

if (require.main === module) {
  const args = process.argv.slice(2);
  const dependenciesOnly = args.includes('--dependencies-only');
  const [manager, executable, spec, ...rest] = args.filter(
    arg => arg !== '--dependencies-only'
  );
  if (rest.length) {
    console.error(USAGE);
    process.exit(1);
  }
  checkCliInstall({ manager, executable, spec, dependenciesOnly }).catch(
    error => {
      console.error(error.message);
      process.exitCode = 1;
    }
  );
}
