import {
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  download,
  type BuildResultV2Typical,
  type NodejsLambda,
} from '@vercel/build-utils';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { build } from '../src/index';

const require_ = createRequire(import.meta.url);

let workPath: string;
beforeEach(async () => {
  workPath = await realpath(await mkdtemp(join(tmpdir(), 'be-schedules-')));
  await writeFile(join(workPath, 'package.json'), '{ "name": "jobs" }');
});
afterEach(async () => {
  await rm(workPath, { recursive: true, force: true });
});

function buildSchedule(...files: string[]) {
  return build({
    files: {},
    workPath,
    repoRootPath: workPath,
    entrypoint: files[0],
    meta: { skipDownload: true },
    config: {
      zeroConfig: true,
      serviceName: 'jobs',
      schedulesEntrypoint: { files },
      functions: {},
      projectSettings: { installCommand: '' },
    },
    service: { name: 'jobs', type: 'job', trigger: 'schedule' },
  }) as Promise<BuildResultV2Typical>;
}

const firing = {
  'ce-specversion': '1.0',
  'ce-type': 'com.vercel.schedule.v1beta',
  'ce-source': '/schedule/default/jobs.cleanup',
  'ce-id': 'exec_1',
  'ce-vssscheduleid': 'sch_1',
  'ce-vssschedulename': 'jobs.cleanup',
  'ce-vssnamespace': 'default',
  'ce-vssscheduledat': '2026-11-12T03:00:00.000Z',
  'ce-vssschedulesource': 'static',
  'ce-vssexpression': '0 3 * * *',
};

async function dispatch(
  fn: (req: unknown, res: unknown) => Promise<void>,
  headers: Record<string, string>
): Promise<number> {
  const res = { statusCode: 0, end() {} };
  await fn({ method: 'POST', url: '/', headers }, res);
  return res.statusCode;
}

/** Run `test` with the request handler of `lambda`, downloaded to disk. */
async function withHandler(
  lambda: NodejsLambda,
  test: (
    handler: (req: unknown, res: unknown) => Promise<void>
  ) => Promise<void>
): Promise<void> {
  const outDir = await mkdtemp(join(tmpdir(), 'be-schedules-out-'));
  try {
    await download(lambda.files!, outDir);
    const { default: handler } = await import(
      pathToFileURL(join(outDir, lambda.handler)).href
    );
    await test(handler);
  } finally {
    await rm(outDir, { recursive: true, force: true });
  }
}

describe.skipIf(process.platform === 'win32')('schedule builds', () => {
  // `.js` and `.ts` without `"type": "module"` bundle to CommonJS, like
  // `.cts`, even with `export const config`. `.mjs` and `.mts` bundle to ESM.
  it.each([
    ['cleanup.js', 'cjs'],
    ['cleanup.mjs', 'mjs'],
    ['cleanup.ts', 'cjs'],
    ['cleanup.cts', 'cjs'],
    ['cleanup.mts', 'mjs'],
  ])(
    'builds %s as a schedule function that runs its default export',
    async (entrypoint, extension) => {
      const typed = /\.[cm]?ts$/.test(entrypoint);
      await writeFile(
        join(workPath, entrypoint),
        `
      export const config = {
        schedule: '0 3 * * *',
        timezone: 'America/New_York',
        jitter: 5,
        maxDuration: 900,
        regions: ['fra1'],
      };
      export default async function (metadata${typed ? ': { scheduleId: string }' : ''}) {
        (globalThis${typed ? ' as any' : ''}).__scheduleCalls.push(metadata);
        if (metadata.scheduleId === 'sch_fail') throw new Error('boom');
        // What a \`handleSchedule\` route handler does with the metadata.
        if (metadata.scheduleId === 'sch_route') return new Response(null, { status: 500 });
        if (metadata.scheduleId === 'sch_redirect') return new Response(null, { status: 302 });
        if (metadata.scheduleId === 'sch_response') return new Response('done');
      }
      `
      );

      const result = await buildSchedule(entrypoint);

      expect(result.schedules).toEqual({
        'jobs.cleanup': {
          schedule: '0 3 * * *',
          timezone: 'America/New_York',
          jitter: 5,
          function: 'schedules-fra1-15m',
        },
      });
      expect(result.routes).toBeUndefined();
      expect(Object.keys(result.output)).toEqual(['schedules-fra1-15m']);
      const lambda = result.output[
        'schedules-fra1-15m'
      ] as unknown as NodejsLambda;
      expect(lambda).toMatchObject({
        experimentalTriggers: [{ type: 'schedule/v1beta' }],
        maxDuration: 900,
        regions: ['fra1'],
      });
      expect(lambda.handler).toBe(`__vc_schedule_entry.${extension}`);

      const calls: { name: string; scheduledAt: Date }[] = [];
      (globalThis as any).__scheduleCalls = calls;
      try {
        await withHandler(lambda, async handler => {
          expect(await dispatch(handler, firing)).toBe(200);
          expect(calls).toEqual([
            {
              scheduleId: 'sch_1',
              executionId: 'exec_1',
              name: 'jobs.cleanup',
              namespace: 'default',
              scheduledAt: new Date('2026-11-12T03:00:00.000Z'),
              source: 'static',
              expression: '0 3 * * *',
            },
          ]);

          const { 'ce-vssschedulename': _, ...missingName } = firing;
          expect(await dispatch(handler, missingName)).toBe(400);
          expect(
            await dispatch(handler, {
              ...firing,
              'ce-vssscheduleid': 'sch_fail',
            })
          ).toBe(500);
          expect(
            await dispatch(handler, {
              ...firing,
              'ce-vssscheduleid': 'sch_route',
            })
          ).toBe(500);
          expect(
            await dispatch(handler, {
              ...firing,
              'ce-vssscheduleid': 'sch_redirect',
            })
          ).toBe(200);
          expect(
            await dispatch(handler, {
              ...firing,
              'ce-vssscheduleid': 'sch_response',
            })
          ).toBe(200);
          expect(calls).toHaveLength(5);
        });
      } finally {
        delete (globalThis as any).__scheduleCalls;
      }
    },
    30_000
  );

  it('names the schedule and its function after `config.name`', async () => {
    await writeFile(
      join(workPath, 'cleanup.ts'),
      "export const config = { schedule: '0 3 * * *', name: 'nightly' };\nexport default async function () {}"
    );

    const result = await buildSchedule('cleanup.ts');

    expect(result.schedules).toEqual({
      'jobs.nightly': { schedule: '0 3 * * *', function: 'schedules' },
    });
  }, 30_000);

  it('packs the schedules of several files into functions by their settings', async () => {
    const job = (config: string) =>
      `export const config = { schedule: '0 3 * * *'${config} };\nexport default async function () {}`;
    await writeFile(join(workPath, 'cleanup.ts'), job(''));
    await writeFile(join(workPath, 'digest.ts'), job(''));
    await writeFile(join(workPath, 'reindex.ts'), job(', maxDuration: 900'));

    const result = await buildSchedule('cleanup.ts', 'digest.ts', 'reindex.ts');

    expect(result.schedules).toEqual({
      'jobs.cleanup': { schedule: '0 3 * * *', function: 'schedules' },
      'jobs.digest': { schedule: '0 3 * * *', function: 'schedules' },
      'jobs.reindex': { schedule: '0 3 * * *', function: 'schedules-15m' },
    });
    expect(Object.keys(result.output).sort()).toEqual([
      'schedules',
      'schedules-15m',
    ]);
    expect(result.output['schedules-15m']).toMatchObject({ maxDuration: 900 });
  }, 30_000);

  it("runs the file of each firing's schedule, so a file that fails to load fails only its own firings", async () => {
    await mkdir(join(workPath, 'billing'));
    await writeFile(
      join(workPath, 'cleanup.ts'),
      "export const config = { schedule: '0 3 * * *' };\nexport default async function () { (globalThis as any).__scheduleCalls.push('cleanup'); }"
    );
    await writeFile(
      join(workPath, 'billing/invoice.ts'),
      "export const config = { schedule: '0 3 * * *' };\nthrow new Error('boom');\nexport default async function () {}"
    );
    await writeFile(
      join(workPath, 'reindex.ts'),
      "export const config = { schedule: '0 3 * * *', maxDuration: 900 };\nexport default async function () {}"
    );

    const result = await buildSchedule(
      'billing/invoice.ts',
      'cleanup.ts',
      'reindex.ts'
    );

    const calls: string[] = [];
    (globalThis as any).__scheduleCalls = calls;
    const named = (name: string) => ({ ...firing, 'ce-vssschedulename': name });
    try {
      await withHandler(
        result.output.schedules as unknown as NodejsLambda,
        async handler => {
          expect(await dispatch(handler, named('jobs.invoice'))).toBe(500);
          expect(await dispatch(handler, named('jobs.cleanup'))).toBe(200);
          // Served by the `schedules-15m` function.
          expect(await dispatch(handler, named('jobs.reindex'))).toBe(500);
        }
      );
    } finally {
      delete (globalThis as any).__scheduleCalls;
    }
    expect(calls).toEqual(['cleanup']);
  }, 30_000);

  // `strict` only applies under `billing`, where `invoice.ts` is first.
  it('checks each file with its nearest tsconfig.json', async () => {
    // The type check runs when the files can resolve TypeScript.
    await mkdir(join(workPath, 'node_modules'));
    await symlink(
      dirname(
        createRequire(import.meta.url).resolve('typescript/package.json')
      ),
      join(workPath, 'node_modules/typescript')
    );
    await mkdir(join(workPath, 'billing'));
    await writeFile(
      join(workPath, 'billing/tsconfig.json'),
      '{ "compilerOptions": { "strict": true, "module": "nodenext" } }'
    );
    await writeFile(
      join(workPath, 'billing/invoice.ts'),
      "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}"
    );
    await writeFile(
      join(workPath, 'cleanup.ts'),
      "export const config = { schedule: '0 3 * * *' };\nexport default async function (metadata) { return metadata; }"
    );

    const result = await buildSchedule('billing/invoice.ts', 'cleanup.ts');

    expect(Object.keys(result.schedules!)).toEqual([
      'jobs.invoice',
      'jobs.cleanup',
    ]);
  }, 30_000);

  it('rejects two files that declare the same schedule', async () => {
    await mkdir(join(workPath, 'a'));
    await mkdir(join(workPath, 'b'));
    const job =
      "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}";
    await writeFile(join(workPath, 'a/cleanup.ts'), job);
    await writeFile(join(workPath, 'b/cleanup.ts'), job);

    await expect(
      buildSchedule('a/cleanup.ts', 'b/cleanup.ts')
    ).rejects.toMatchObject({
      code: 'NODE_INVALID_SCHEDULE',
      message:
        'Can\'t build schedule "jobs": "a/cleanup.ts" and "b/cleanup.ts" both declare the schedule "jobs.cleanup". Set a different `config.name` in one of them.',
    });
  }, 30_000);

  it('builds symlinked entrypoints that resolve to the same file', async () => {
    await writeFile(
      join(workPath, 'cleanup.ts'),
      "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}"
    );
    await symlink(join(workPath, 'cleanup.ts'), join(workPath, 'alias.ts'));

    const result = await buildSchedule('alias.ts', 'cleanup.ts');

    expect(Object.keys(result.schedules!)).toEqual([
      'jobs.alias',
      'jobs.cleanup',
    ]);
  }, 30_000);

  it.each([
    [
      'no config',
      'export default async function () {}',
      `Can't build schedule "jobs": "cleanup.ts" must declare its schedule with \`export const config = { schedule: '0 3 * * *' }\`.`,
    ],
    [
      'a config without a schedule',
      'export const config = { maxDuration: 60 };\nexport default async function () {}',
      `Can't build schedule "jobs": the \`config\` export of "cleanup.ts" is invalid: Invalid data: config must have required property 'schedule'. It must be an object literal.`,
    ],
    [
      'an unsupported config setting',
      "export const config = { schedule: '0 3 * * *', memory: 1024 };\nexport default async function () {}",
      'Can\'t build schedule "jobs": `config.memory` in "cleanup.ts" isn\'t supported. A schedule\'s `config` can set `schedule`, `name`, `timezone`, `jitter`, `maxDuration` and `regions`.',
    ],
    [
      'an invalid config.name',
      "export const config = { schedule: '0 3 * * *', name: 'night ly' };\nexport default async function () {}",
      'Can\'t build schedule "jobs": the schedule name "jobs.night ly" is invalid. Names can have at most 256 characters, and contain only letters, numbers, ".", "_" and "-". Change `config.name` in "cleanup.ts".',
    ],
    [
      'no default export',
      "export const config = { schedule: '0 3 * * *' };\nexport async function cleanup() {}",
      'Can\'t build schedule "jobs": "cleanup.ts" has no default export. Export the function that runs each firing, such as `export default async function () {}`.',
    ],
  ])(
    'rejects an entrypoint with %s',
    async (_, source, message) => {
      await writeFile(join(workPath, 'cleanup.ts'), source);
      await expect(buildSchedule('cleanup.ts')).rejects.toMatchObject({
        code: 'NODE_INVALID_SCHEDULE',
        message,
      });
    },
    30_000
  );

  describe('with TypeScript installed', () => {
    beforeEach(async () => {
      await mkdir(join(workPath, 'node_modules'));
      await symlink(
        dirname(require_.resolve('typescript/package.json')),
        join(workPath, 'node_modules/typescript')
      );
    });

    it.each([
      ['cleanup.ts', 'async function () {}'],
      ['cleanup.ts', 'function (metadata) {}'],
      ['cleanup.ts', '({ name }: { name: string }, retries = 3) => {}'],
      ['cleanup.ts', '(metadata: Record<string, unknown>) => {}'],
      // The check imports the entrypoint as `./cleanup.mjs` and `./cleanup.cjs`.
      ['cleanup.mts', 'async function (metadata: { scheduledAt: Date }) {}'],
      ['cleanup.cts', 'async function (metadata: { scheduledAt: Date }) {}'],
    ])(
      'builds %s with a default export of `%s`',
      async (entrypoint, handler) => {
        await writeFile(
          join(workPath, entrypoint),
          `export const config = { schedule: '0 3 * * *' };\nexport default ${handler};\n`
        );
        const result = await buildSchedule(entrypoint);
        expect(Object.keys(result.output)).toEqual(['schedules']);
      },
      30_000
    );

    it.each([
      [
        '(count: number) => {}',
        "Type '(count: number) => void' does not satisfy the constraint 'ScheduleHandler'.",
      ],
      [
        '(metadata: { name: string }, foo: string) => {}',
        'Target signature provides too few arguments. Expected 2 or more, but got 1.',
      ],
      [
        '(metadata: Record<string, string>) => {}',
        "Type 'Date' is not assignable to type 'string'.",
      ],
      [
        '(metadata: { scheduleId: string; executionId: string; name: string; namespace: string; scheduledAt: Date; source: string; expression: string; jobId: string }) => {}',
        "Property 'jobId' is missing in type 'ScheduleMetadata'",
      ],
    ])(
      'rejects a default export of `%s`',
      async (handler, reason) => {
        await writeFile(
          join(workPath, 'cleanup.ts'),
          `export const config = { schedule: '0 3 * * *' };\nexport default ${handler};\n`
        );
        const error = await buildSchedule('cleanup.ts').catch(err => err);
        expect(error.code).toBe('NODE_INVALID_SCHEDULE');
        expect(error.message).toContain(
          'Can\'t build schedule "jobs": each firing calls the default export of "cleanup.ts" with one argument, the schedule\'s metadata, and its type doesn\'t accept that.\n'
        );
        expect(error.message).toContain(reason);
      },
      30_000
    );

    // The check's import of `./cleanup.js` then resolves to another file or
    // to none, so its errors aren't about the entrypoint's default export.
    it.each([
      [
        '[".native", ""]',
        {
          'cleanup.native.ts':
            "const count: number = 'one';\nexport default count;\n",
        },
      ],
      ['[".native"]', {}],
    ])(
      'builds a valid entrypoint with `moduleSuffixes` of %s',
      async (moduleSuffixes, siblings: Record<string, string>) => {
        await writeFile(
          join(workPath, 'tsconfig.json'),
          `{ "compilerOptions": { "module": "NodeNext", "moduleResolution": "NodeNext", "moduleSuffixes": ${moduleSuffixes} } }`
        );
        for (const [name, source] of Object.entries(siblings)) {
          await writeFile(join(workPath, name), source);
        }
        await writeFile(
          join(workPath, 'cleanup.ts'),
          "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}\n"
        );
        const result = await buildSchedule('cleanup.ts');
        expect(Object.keys(result.output)).toEqual(['schedules']);
      },
      30_000
    );

    it('rejects a second matched file whose default export is incompatible', async () => {
      await writeFile(
        join(workPath, 'cleanup.ts'),
        "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}\n"
      );
      await writeFile(
        join(workPath, 'invoice.ts'),
        "export const config = { schedule: '0 3 * * *' };\nexport default (count: number) => count;\n"
      );
      const error = await buildSchedule('cleanup.ts', 'invoice.ts').catch(
        err => err
      );
      expect(error.code).toBe('NODE_INVALID_SCHEDULE');
      expect(error.message).toContain(
        'Can\'t build schedule "jobs": each firing calls the default export of "invoice.ts" with one argument, the schedule\'s metadata, and its type doesn\'t accept that.\n'
      );
      expect(error.message).toContain(
        "Type '(count: number) => number' does not satisfy the constraint 'ScheduleHandler'."
      );
    }, 30_000);
  });

  // The Node preset detects `server.ts`, and the app build would then pick
  // the same file as its entrypoint.
  it("fails an app build whose entrypoint is a schedule's", async () => {
    await writeFile(
      join(workPath, 'server.ts'),
      "export const config = { schedule: '0 3 * * *' };\nexport default async function () {}"
    );
    await expect(
      build({
        files: {},
        workPath,
        repoRootPath: workPath,
        entrypoint: 'package.json',
        meta: {
          skipDownload: true,
          servicesContext: {
            projectRoot: workPath,
            services: [{ name: 'jobs', root: '.', entrypoint: 'server.ts' }],
          },
        },
        config: {
          zeroConfig: true,
          framework: 'node',
          projectSettings: { installCommand: '' },
        },
      })
    ).rejects.toMatchObject({
      code: 'APP_ENTRYPOINT_IS_SCHEDULE',
      message:
        'The app\'s entrypoint "server.ts" is the entrypoint of schedule "jobs", so the app would serve the schedule\'s default export at a public URL. Rename the schedule\'s file. If the project has no app, set its Framework Preset to Other.',
    });
  }, 30_000);
});
