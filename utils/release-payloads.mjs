// Linux fan-in: reuse the native stager, keep candidate tarballs, save one bundle.
// Signing is in native-binaries.yml; publication is in npm-publish.sh.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { platforms as mountHelperPlatforms } from '../packages/drives-mount/scripts/platforms.mjs';
import { platforms } from '../packages/vc-native/scripts/platforms.mjs';
import { cliTarballChangelog } from './cli-tarball-changelog.mjs';

const exec = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../', import.meta.url));

export async function packRelease({
  candidateDirectory,
  binaryDirectory,
  outputDirectory,
  root = repoRoot,
  run = exec,
  fetch = globalThis.fetch,
}) {
  const candidate = JSON.parse(
    await readFile(join(candidateDirectory, 'manifest.json'), 'utf8')
  );
  const cli = candidate.packages.find(p => p.name === 'vercel');
  const npm = join(outputDirectory, 'npm');
  await mkdir(outputDirectory);
  await mkdir(npm);
  for (const pkg of candidate.packages) {
    await copyFile(
      join(candidateDirectory, pkg.tarball),
      join(npm, pkg.tarball)
    );
  }
  // Python distributions were built and tested in the same candidate CI run.
  await cp(
    join(candidateDirectory, 'python'),
    join(outputDirectory, 'python'),
    { recursive: true }
  );
  await cp(
    join(candidateDirectory, 'changelogs'),
    join(outputDirectory, 'changelogs'),
    { recursive: true }
  ).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  const nativePackages = [];
  if (cli) {
    assert.equal(cli.version, candidate.cliVersion);
    const native = join(root, 'packages/vc-native');
    const binaries = join(root, 'internals/cli-core/dist-bin');
    const assets = join(outputDirectory, 'native');
    await mkdir(binaries, { recursive: true });
    await mkdir(assets);
    for (const { asset } of platforms) {
      const source = join(binaryDirectory, asset);
      await copyFile(source, join(binaries, asset));
      await copyFile(source, join(assets, asset));
      await writeFile(
        join(assets, `${asset}.sha256`),
        `${await sha256File(source)}  ${asset}\n`
      );
    }
    // Only these data files come from H. The staging script stays from main.
    await copyFile(
      join(candidateDirectory, 'native-wrapper/bin/vercel'),
      join(native, 'bin/vercel')
    );
    await copyFile(
      join(candidateDirectory, 'native-wrapper/postinstall.mjs'),
      join(native, 'postinstall.mjs')
    );
    await run(process.execPath, [join(native, 'scripts/stage-packages.mjs')], {
      env: { ...process.env, VERCEL_VC_NATIVE_VERSION: cli.version },
    });
    const history = await readFile(
      join(candidateDirectory, 'cli-changelog.md'),
      'utf8'
    );
    for (const name of [...platforms.map(p => p.name), '@vercel/vc-native']) {
      const cwd = join(native, 'dist-native', name.replace('@vercel/', ''));
      const notes = cliTarballChangelog(name, cli.version, history);
      await writeFile(join(cwd, 'CHANGELOG.md'), notes);
      nativePackages.push(await pack(run, cwd, npm, name, cli.version, notes));
    }
    nativePackages.push(
      ...(await packMountHelper({
        root,
        npm,
        cliVersion: cli.version,
        run,
        fetch,
      }))
    );
    await copyFile(
      join(candidateDirectory, 'cli-changelog.md'),
      join(outputDirectory, 'cli-changelog.md')
    );
  }
  const manifest = {
    sourceSha: candidate.sourceSha,
    cliVersion: cli?.version || '',
    // Native dependencies first; preserve CI's pnpm order; CLI last, as before.
    packages: [
      ...nativePackages,
      ...candidate.packages.filter(p => p.name !== 'vercel'),
      ...(cli ? [cli] : []),
    ],
    tags: candidate.tags,
    releases: candidate.packages.filter(pkg => !pkg.generated),
  };
  await writeFile(
    join(npm, 'manifest.json'),
    `${JSON.stringify(manifest, null, 2)}\n`
  );
  return manifest;
}

// npm-publish.sh only accepts snapshot versions in a snapshot.
async function packMountHelper({ root, npm, cliVersion, run, fetch }) {
  const releaseFile = join(
    root,
    'internals/cli-core/src/util/drives/mount-helper-release.ts'
  );
  const { version, sha256 } = (await import(pathToFileURL(releaseFile).href))
    .MOUNT_HELPER_RELEASE;
  if (!version || /[-.]snapshot-[a-f0-9]{12}$/.test(cliVersion)) return [];
  const published = await Promise.all(
    mountHelperPlatforms.map(async ({ name }) => {
      const res = await fetch(`https://registry.npmjs.org/${name}/${version}`);
      if (res.status === 404) return false;
      if (res.ok) return true;
      throw new Error(
        `Registry lookup failed: ${name}@${version} (HTTP ${res.status})`
      );
    })
  );
  if (published.every(Boolean)) return [];
  const helper = join(root, 'packages/drives-mount');
  await run(
    process.execPath,
    [join(helper, 'scripts/stage-packages.mjs'), '--release'],
    { env: { ...process.env, VERCEL_DRIVES_MOUNT_VERSION: version } }
  );
  const packages = [];
  for (const { name } of mountHelperPlatforms) {
    const cwd = join(helper, 'dist-npm', name.replace('@vercel/', ''));
    const actual = await sha256File(join(cwd, 'bin/drives-mount'));
    if (actual !== sha256[name]) {
      throw new Error(
        `${name}@${version} built with SHA-256 ${actual}, not ${sha256[name]} from mount-helper-release.ts. Build it with the Go version in packages/drives-mount/go.mod.`
      );
    }
    packages.push(await pack(run, cwd, npm, name, version));
  }
  return packages;
}

async function pack(run, cwd, npm, name, version, changelog) {
  const { stdout } = await run(
    'npm',
    ['pack', '--ignore-scripts', '--json', '--pack-destination', resolve(npm)],
    { cwd }
  );
  const [packed] = JSON.parse(stdout);
  if (changelog !== undefined) {
    assert.equal(
      packed.files.find(file => file.path === 'CHANGELOG.md')?.size,
      Buffer.byteLength(changelog),
      `Missing or incomplete changelog for ${name}`
    );
  }
  return {
    name,
    version,
    tarball: packed.filename,
    size: packed.size,
    integrity: packed.integrity,
  };
}

async function sha256File(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const [candidateDirectory, binaryDirectory, outputDirectory] =
    process.argv.slice(2);
  packRelease({ candidateDirectory, binaryDirectory, outputDirectory }).catch(
    error => {
      console.error(error.message);
      process.exitCode = 1;
    }
  );
}
