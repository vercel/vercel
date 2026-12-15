import fs from 'fs-extra';
import { dirname, join, relative, sep } from 'path';
import { expect, vi } from 'vitest';
import {
  FileBlob,
  Span,
  getWriteableDirectory,
  type BuilderV2,
  type BuildResultV2,
  type TraceEvent,
} from '@vercel/build-utils';
import * as staticBuildBuilder from '@vercel/static-build';
import build from '../../src/commands/build';
import * as importBuildersModule from '../../src/builders/import-builders';
import * as staticBuilder from '../../src/builders/static-builder';
import * as builderProcessModule from '../../src/util/build/builder-process';
import { setupTmpDir } from '../helpers/setup-unit-fixture';
import { client } from '../mocks/client';

export const fixture = (name: string) =>
  join(__dirname, '../fixtures/unit/commands/build', name);

/**
 * Copy a fixture into an isolated per-test temp directory so split
 * build-integration suites can run in parallel without overwriting shared
 * fixtures such as `static` and `node`.
 */
export const copyFixture = (name: string) => {
  const src = fixture(name);
  const dest = setupTmpDir(name);
  fs.copySync(src, dest, {
    filter: filePath => {
      const rel = relative(src, filePath);
      if (!rel) return true;
      const parts = rel.split(sep);
      if (parts[0] === 'node_modules') return false;
      if (parts[0] === '.vercel' && parts[1] === 'output') return false;
      return true;
    },
  });
  // Expose `@types/node` in the parent of the temp fixture directory so
  // TypeScript fixtures like `node` resolve Node built-in types just as they
  // do when located inside the repository tree, without polluting `cwd`.
  const typesNodeSrc = join(__dirname, '../../node_modules/@types/node');
  if (fs.existsSync(typesNodeSrc)) {
    const typesDir = join(dirname(dest), 'node_modules', '@types');
    fs.ensureDirSync(typesDir);
    fs.symlinkSync(
      fs.realpathSync(typesNodeSrc),
      join(typesDir, 'node'),
      'junction'
    );
  }
  return dest;
};

export const daemonImage = `vcr.vercel.com/team/project/daemon.heartbeat@sha256:${'a'.repeat(64)}`;

export async function fakeDaemonBuild(
  options: Parameters<BuilderV2['build']>[0]
): Promise<BuildResultV2> {
  const daemon = options.config.daemon;
  return daemon
    ? {
        output: {},
        daemons: {
          [daemon.name]: {
            runtime: 'container',
            image: daemonImage,
            instances: daemon.instances!,
          },
        },
      }
    : { output: { 'index.html': new FileBlob({ data: 'web' }) } };
}

/** Asserts the output describes `fakeDaemonBuild`'s heartbeat daemon. */
export async function expectHeartbeatDaemonOutput(output: string) {
  expect(await fs.readJSON(join(output, 'config.json'))).toMatchObject({
    version: 3,
    daemons: { heartbeat: {} },
  });
  expect(
    await fs.readJSON(join(output, 'daemons/heartbeat/.vc-config.json'))
  ).toEqual({
    runtime: 'container',
    image: daemonImage,
    instances: { sfo1: 1 },
  });
}

/** Use real static builders to check which files a deployment would publish. */
export async function buildWithFakeBuilders(
  cwd: string,
  fakeBuild: BuilderV2['build']
): Promise<number> {
  const builder: BuilderV2 = { version: 2, build: fakeBuild };
  const importer = vi
    .spyOn(importBuildersModule, 'importBuilders')
    .mockImplementation(
      async specs =>
        new Map(
          [...specs].map(name => [
            name,
            {
              path: `/virtual/${name}/index.js`,
              pkgPath: `/virtual/${name}/package.json`,
              pkg: { name, version: '1.0.0' },
              dynamicallyInstalled: false,
              builder:
                name === '@vercel/static'
                  ? staticBuilder
                  : name === '@vercel/static-build'
                    ? staticBuildBuilder
                    : builder,
            },
          ])
        )
    );
  const subprocess = vi
    .spyOn(builderProcessModule, 'canBuildInSubprocess')
    .mockReturnValue(false);
  try {
    client.cwd = cwd;
    return await build(client);
  } finally {
    importer.mockRestore();
    subprocess.mockRestore();
  }
}

/** Builds and returns every emitted span event, grouped by span name. */
export async function buildAndCollectSpans(
  cwd: string,
  {
    fakeBuild = fakeDaemonBuild,
    exitCode = 0,
  }: { fakeBuild?: BuilderV2['build']; exitCode?: number } = {}
): Promise<Record<string, TraceEvent[]>> {
  const events: TraceEvent[] = [];
  client.rootSpan = new Span({
    name: 'test',
    reporter: { report: event => events.push(event) },
  });
  try {
    expect(await buildWithFakeBuilders(cwd, fakeBuild)).toBe(exitCode);
  } finally {
    client.rootSpan = undefined;
  }
  const spans: Record<string, TraceEvent[]> = {};
  for (const event of events) {
    (spans[event.name] ??= []).push(event);
  }
  return spans;
}

/** Sum and max, in rounded milliseconds, of the emitted `vc.builder` span durations. */
export function builderSpanTotals(builders: TraceEvent[]) {
  const durationsMs = builders.map(event => event.duration / 1000);
  return {
    sum: String(Math.round(durationsMs.reduce((sum, ms) => sum + ms, 0))),
    max: String(Math.round(Math.max(...durationsMs))),
  };
}

export const flakey =
  process.platform === 'win32' &&
  ['v22', 'v24'].some(version => process.version.startsWith(version));

export async function createTempServicesProject(params: {
  experimentalServices: Record<string, unknown>;
  files: Record<string, string>;
}) {
  const cwd = await getWriteableDirectory();
  await fs.ensureDir(join(cwd, '.vercel'));
  await fs.writeJSON(join(cwd, '.vercel', 'project.json'), {
    orgId: '.',
    projectId: '.',
    settings: {
      framework: null,
      installCommand: '',
    },
  });
  await fs.writeJSON(join(cwd, 'vercel.json'), {
    experimentalServices: params.experimentalServices,
  });
  await Promise.all(
    Object.entries(params.files).map(([name, contents]) =>
      fs.writeFile(join(cwd, name), contents)
    )
  );
  return cwd;
}
