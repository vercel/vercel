// Builds the helper for each platform, stages one npm package per platform in
// dist-npm/, and writes the version and SHA-256 of each binary into the CLI,
// which installs only that version and runs only those binaries. Publish the
// staged packages and commit the CLI file together. The release passes
// --release, checks the hashes against the committed file instead, and leaves
// out versions already on npm.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { platforms } from './platforms.mjs';

const run = promisify(execFile);
const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliPackageJson = JSON.parse(
  await readFile(
    join(packageRoot, '..', '..', 'internals', 'cli-core', 'package.json'),
    'utf8'
  )
);
const version =
  process.env.VERCEL_DRIVES_MOUNT_VERSION ?? cliPackageJson.version;
const outputRoot = join(packageRoot, 'dist-npm');
const releaseFile = join(
  packageRoot,
  '..',
  '..',
  'internals',
  'cli-core',
  'src',
  'util',
  'drives',
  'mount-helper-release.ts'
);
const releasing = process.argv.includes('--release');
const goVersion = (await readFile(join(packageRoot, 'go.mod'), 'utf8')).match(
  /^go (\S+)$/m
)[1];
const sha256 = {};

for (const platform of releasing ? [] : platforms) {
  const res = await fetch(
    `https://registry.npmjs.org/${platform.name}/${version}`
  );
  if (res.status !== 404) {
    console.error(
      `${platform.name}@${version} is already published or npm can't say (HTTP ${res.status}). Set VERCEL_DRIVES_MOUNT_VERSION to a new version.`
    );
    process.exit(1);
  }
}

await rm(outputRoot, { recursive: true, force: true });

for (const platform of platforms) {
  const packageDir = join(outputRoot, platform.name.replace('@vercel/', ''));
  const binary = join(packageDir, 'bin', 'drives-mount');
  await mkdir(join(packageDir, 'bin'), { recursive: true });
  await run(
    'go',
    [
      'build',
      '-trimpath',
      '-buildvcs=false',
      '-ldflags=-s -w',
      '-o',
      binary,
      '.',
    ],
    {
      cwd: packageRoot,
      env: {
        ...process.env,
        CGO_ENABLED: '0',
        GOTOOLCHAIN: `go${goVersion}`,
        GOOS: platform.goos,
        GOARCH: platform.goarch,
      },
    }
  );
  const manifest = {
    name: platform.name,
    version,
    description: `Drive mount helper of the Vercel CLI for ${platform.os} ${platform.cpu}`,
    license: 'Apache-2.0',
    homepage: 'https://vercel.com',
    repository: {
      type: 'git',
      url: 'https://github.com/vercel/vercel.git',
      directory: 'packages/drives-mount',
    },
    os: [platform.os],
    cpu: [platform.cpu],
    files: ['bin'],
    publishConfig: { access: 'public' },
  };
  await writeFile(
    join(packageDir, 'package.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  sha256[platform.name] = createHash('sha256')
    .update(await readFile(binary))
    .digest('hex');
  console.log(`staged ${platform.name}@${version}`);
}

if (releasing) process.exit(0);

const release = await readFile(releaseFile, 'utf8');
const start = release.indexOf('} = {');
await writeFile(
  releaseFile,
  `${release.slice(0, start)}} = ${JSON.stringify({ version, sha256 }, null, 2)};\n`
);
await run('pnpm', ['exec', 'biome', 'format', '--write', releaseFile], {
  cwd: join(packageRoot, '..', '..'),
});
console.log(`wrote ${releaseFile}`);
