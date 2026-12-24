import { mkdir, mkdtemp, rm, symlink, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { basename, join } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { VercelJsonSchedule } from '@vercel/build-utils';
import { planScheduleServices } from '../../src/schedule-services';

const nightly: VercelJsonSchedule = {
  name: 'nightly',
  schedule: '0 0 * * *',
  timezone: 'Europe/Lisbon',
  jitter: 5,
  root: 'jobs/',
  entrypoint: 'Dockerfile.jobs',
  run: ['python', 'task.py', '', '$HOME'],
};
const files = ['jobs/Dockerfile.jobs'];

let workPath: string;
beforeEach(async () => {
  workPath = await mkdtemp(join(tmpdir(), 'schedule-services-'));
  await mkdir(join(workPath, 'jobs'));
  await writeFile(join(workPath, 'jobs/Dockerfile.jobs'), 'FROM scratch');
});
afterEach(async () => {
  await rm(workPath, { recursive: true, force: true });
});

describe('command schedule planning', () => {
  it("builds each schedule as a container service with the schedule's root and entrypoint", async () => {
    const hourly = {
      ...nightly,
      name: 'hourly',
      run: ['python', 'other.py'],
    };
    const plan = await planScheduleServices({
      schedules: [nightly, hourly],
      workPath,
      files,
    });
    expect(plan.services[0]!).toMatchObject({
      name: 'nightly',
      root: 'jobs',
      runtime: 'container',
      entrypoint: 'Dockerfile.jobs',
      functions: {},
      builder: {
        src: files[0],
        use: '@vercel/container',
        config: {
          zeroConfig: true,
          workspace: 'jobs',
          schedulesCommand: { command: nightly.run },
        },
      },
    });
    expect(plan.services[1]!.builder.config).toMatchObject({
      schedulesCommand: { command: hourly.run },
    });
    expect(plan.targets.get('nightly')).toEqual({
      name: 'nightly',
      schedule: nightly.schedule,
      timezone: nightly.timezone,
      jitter: nightly.jitter,
      function: 'nightly',
      service: 'nightly',
    });
    expect(plan.services.map(service => service.name)).toEqual([
      'nightly',
      'hourly',
    ]);
  });

  it('plans a command schedule with a prebuilt VCR image without local source files', async () => {
    const plan = await planScheduleServices({
      schedules: [
        {
          name: 'nightly',
          schedule: '0 0 * * *',
          timezone: 'Europe/Lisbon',
          jitter: 5,
          image: 'vcr.vercel.com/acme/shop/cli',
          run: ['python', 'task.py'],
          bindings: [
            { type: 'service', service: 'api', format: 'url', env: 'API_URL' },
          ],
        },
      ],
      workPath,
      files: [],
    });
    expect(plan.services).toHaveLength(1);
    expect(plan.services[0]!).toMatchObject({
      name: 'nightly',
      root: '.',
      runtime: 'container',
      image: 'vcr.vercel.com/acme/shop/cli:latest',
      functions: {},
      bindings: [
        { type: 'service', service: 'api', format: 'url', env: 'API_URL' },
      ],
      builder: {
        src: '.vercel/images/nightly/<image>',
        use: '@vercel/container',
        config: {
          zeroConfig: true,
          handler: 'vcr.vercel.com/acme/shop/cli:latest',
          schedulesCommand: { command: ['python', 'task.py'] },
        },
      },
    });
    expect(plan.targets.get('nightly')).toEqual({
      name: 'nightly',
      schedule: '0 0 * * *',
      timezone: 'Europe/Lisbon',
      jitter: 5,
      function: 'nightly',
      service: 'nightly',
    });
    expect(plan.sourceFiles).toEqual([]);
    expect(plan.entrypoints).toEqual([]);
  });

  it.each([
    true,
    false,
  ])('forwards publishContainerImages = %s to the container builder without leaking it to Build Output targets', async publishContainerImages => {
    const plan = await planScheduleServices({
      schedules: [{ ...nightly, publishContainerImages }],
      workPath,
      files,
    });
    expect(plan.services[0]!.builder.config).toMatchObject({
      schedulesCommand: { command: nightly.run },
      publishContainerImages,
    });
    expect(plan.targets.get('nightly')).toEqual({
      name: 'nightly',
      schedule: nightly.schedule,
      timezone: nightly.timezone,
      jitter: nightly.jitter,
      function: 'nightly',
      service: 'nightly',
    });
    expect(plan.targets.get('nightly')).not.toHaveProperty(
      'publishContainerImages'
    );
  });

  it('leaves HTTP and topic schedules for Build Output', async () => {
    const plan = await planScheduleServices({
      schedules: [
        nightly,
        { name: 'http', schedule: '* * * * *', path: '/api/task' },
        { name: 'queue', schedule: '* * * * *', topic: 'jobs' },
      ],
      workPath,
      files,
    });
    expect(plan.services.map(service => service.name)).toEqual(['nightly']);
    expect([...plan.targets.keys()]).toEqual(['nightly']);
    expect(plan.sourceFiles).toEqual(files);
  });

  // Same rule as a daemon `root`.
  it('builds a root above the project inside the repository', async () => {
    const projectPath = join(workPath, 'apps/web');
    await mkdir(projectPath, { recursive: true });
    const plan = await planScheduleServices({
      schedules: [{ ...nightly, root: '../../jobs/' }],
      workPath: projectPath,
      repoRootPath: workPath,
      files: [],
    });
    expect(plan.services[0]!).toMatchObject({
      root: '../../jobs',
      entrypoint: 'Dockerfile.jobs',
      builder: {
        src: '../../jobs/Dockerfile.jobs',
        config: { workspace: '../../jobs' },
      },
    });
    expect(plan.sourceFiles).toEqual(['../../jobs/Dockerfile.jobs']);
  });

  it('rejects a root outside the repository', async () => {
    const projectPath = join(workPath, 'app');
    await mkdir(projectPath);
    const plan = (root: string) =>
      planScheduleServices({
        schedules: [{ ...nightly, root }],
        workPath: projectPath,
        repoRootPath: workPath,
        files: [],
      });
    const outside = await mkdtemp(join(tmpdir(), 'schedule-services-out-'));
    try {
      await writeFile(join(outside, 'Dockerfile.jobs'), 'FROM scratch');
      // A `vercel.json` root is a POSIX path on every platform.
      const above = `../../${basename(outside)}`;
      await expect(plan(above)).rejects.toMatchObject({
        code: 'INVALID_SCHEDULE_SERVICE',
        message: `Can't build schedule "nightly": \`root\` "${above}" is outside the repository.`,
      });
      // Through a symlink in the repository.
      await symlink(outside, join(workPath, 'linked'));
      await expect(plan('../linked')).rejects.toMatchObject({
        code: 'INVALID_SCHEDULE_SERVICE',
        message:
          'Can\'t build schedule "nightly": `root` "../linked" is outside the repository.',
      });
      await expect(plan(outside)).rejects.toMatchObject({
        code: 'INVALID_SCHEDULE_SERVICE',
        message: `Can't build schedule "nightly": \`root\` "${outside}" must be a relative path.`,
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  // The root is the build context, and file listing follows symlinks.
  it('rejects a root that is a symlink to a directory outside the project', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'schedule-services-out-'));
    try {
      await writeFile(join(outside, 'Dockerfile.jobs'), 'FROM scratch');
      await symlink(outside, join(workPath, 'linked'));
      await expect(
        planScheduleServices({
          schedules: [{ ...nightly, root: 'linked' }],
          workPath,
          files: ['linked/Dockerfile.jobs'],
        })
      ).rejects.toMatchObject({
        code: 'INVALID_SCHEDULE_SERVICE',
        message:
          'Can\'t build schedule "nightly": `root` "linked" is a symlink to a directory outside the project.',
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('rejects a Dockerfile that is a symlink to a file outside the project', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'schedule-services-out-'));
    try {
      await writeFile(join(outside, 'Dockerfile'), 'FROM scratch');
      await symlink(
        join(outside, 'Dockerfile'),
        join(workPath, 'jobs/Dockerfile')
      );
      await expect(
        planScheduleServices({
          schedules: [{ ...nightly, entrypoint: 'Dockerfile' }],
          workPath,
          files: ['jobs/Dockerfile'],
        })
      ).rejects.toMatchObject({
        code: 'INVALID_SCHEDULE_SERVICE',
        message:
          'Can\'t build schedule "nightly": "jobs/Dockerfile" is a symlink to a file outside the project.',
      });
    } finally {
      await rm(outside, { recursive: true, force: true });
    }
  });

  it('allows a root that is a symlink inside the project', async () => {
    await symlink(join(workPath, 'jobs'), join(workPath, 'alias'));
    const plan = await planScheduleServices({
      schedules: [{ ...nightly, root: 'alias' }],
      workPath,
      files: ['alias/Dockerfile.jobs'],
    });
    expect(plan.sourceFiles).toEqual(['alias/Dockerfile.jobs']);
  });

  it('rejects missing or excluded Dockerfiles before building', async () => {
    await expect(
      planScheduleServices({
        schedules: [nightly],
        workPath,
        files: [],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message: expect.stringContaining(
        '"jobs/Dockerfile.jobs" isn\'t in the project files.'
      ),
    });
  });

  it('rejects a top-level `functions` key that names a Dockerfile', async () => {
    await expect(
      planScheduleServices({
        schedules: [nightly],
        workPath,
        files,
        functions: { 'jobs/Dockerfile.jobs': { maxDuration: 5 } },
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message: expect.stringContaining(
        '`functions["jobs/Dockerfile.jobs"]` names its Dockerfile'
      ),
    });
  });

  // Detection reports a pattern that matches nothing else.
  it('leaves `functions` patterns that match a Dockerfile to detection', async () => {
    const plan = await planScheduleServices({
      schedules: [nightly],
      workPath,
      files,
      functions: { 'jobs/*': { maxDuration: 5 } },
    });
    expect(plan.services[0]!.functions).toEqual({});
  });
});

describe('Python schedule planning', () => {
  const jobs: VercelJsonSchedule = {
    name: 'jobs',
    root: 'jobs/',
    entrypoint: 'tasks',
    runtime: 'python',
  };

  beforeEach(() => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES', '1');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES', undefined);
    await writeFile(join(workPath, 'jobs/tasks.py'), '');
    await expect(
      planScheduleServices({
        schedules: [nightly, jobs],
        workPath,
        files: [...files, 'jobs/tasks.py'],
      })
    ).rejects.toMatchObject({
      code: 'PYTHON_SCHEDULES_NOT_ENABLED',
      message:
        'Can\'t build schedule "jobs": Python schedules are experimental. Set the environment variable VERCEL_EXPERIMENTAL_PYTHON_SCHEDULES=1 to build them.',
    });
  });

  it("builds a Python service in the schedule's root that serves its module", async () => {
    await writeFile(join(workPath, 'jobs/tasks.py'), '');
    const plan = await planScheduleServices({
      schedules: [jobs],
      workPath,
      files: ['jobs/tasks.py'],
    });
    expect(plan.services).toEqual([
      {
        schema: 'experimentalServicesV2',
        name: 'jobs',
        root: 'jobs',
        runtime: 'python',
        entrypoint: 'tasks.py',
        builder: {
          src: 'jobs/tasks.py',
          use: '@vercel/python',
          config: {
            zeroConfig: true,
            workspace: 'jobs',
            schedulesModule: { module: 'tasks' },
          },
        },
        functions: {},
      },
    ]);
    // The schedules come from the service's build.
    expect(plan.targets.size).toBe(0);
    expect(plan.sourceFiles).toEqual(['jobs/tasks.py']);
  });

  it('builds a package from its __init__.py, as Python imports it', async () => {
    await mkdir(join(workPath, 'jobs/tasks'));
    await writeFile(join(workPath, 'jobs/tasks.py'), '');
    await writeFile(join(workPath, 'jobs/tasks/__init__.py'), '');
    const plan = await planScheduleServices({
      schedules: [jobs],
      workPath,
      files: ['jobs/tasks.py', 'jobs/tasks/__init__.py'],
    });
    expect(plan.services[0]!.entrypoint).toBe('tasks/__init__.py');
  });

  it('rejects a module that is not in the root', async () => {
    await writeFile(join(workPath, 'tasks.py'), '');
    await expect(
      planScheduleServices({
        schedules: [jobs],
        workPath,
        files: ['tasks.py'],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message:
        'Can\'t build schedule "jobs": module "tasks" isn\'t in the project files. Expected "jobs/tasks/__init__.py" or "jobs/tasks.py". Check `root` and `entrypoint`, and that .vercelignore doesn\'t exclude it.',
    });
  });

  it('rejects a top-level `functions` key that names the module', async () => {
    await writeFile(join(workPath, 'jobs/tasks.py'), '');
    await expect(
      planScheduleServices({
        schedules: [jobs],
        workPath,
        files: ['jobs/tasks.py'],
        functions: { 'jobs/tasks.py': { maxDuration: 5 } },
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message: expect.stringContaining(
        '`functions["jobs/tasks.py"]` names its module, but schedules run as services and don\'t use top-level `functions`. Remove it, and set `max_duration` and `regions` on `@schedule` instead.'
      ),
    });
  });

  // Same rule as a command schedule's root.
  it('builds a root above the project inside the repository', async () => {
    const projectPath = join(workPath, 'apps/web');
    await mkdir(projectPath, { recursive: true });
    await writeFile(join(workPath, 'jobs/tasks.py'), '');
    const plan = await planScheduleServices({
      schedules: [{ ...jobs, root: '../../jobs' }],
      workPath: projectPath,
      repoRootPath: workPath,
      files: [],
    });
    expect(plan.services[0]!).toMatchObject({
      root: '../../jobs',
      entrypoint: 'tasks.py',
      builder: {
        src: '../../jobs/tasks.py',
        config: { workspace: '../../jobs' },
      },
    });
  });
});

describe('Node.js schedule planning', () => {
  const cleanup: VercelJsonSchedule = {
    name: 'jobs',
    root: 'jobs/',
    entrypoint: 'cleanup.ts',
    runtime: 'node',
  };

  beforeEach(async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_NODE_SCHEDULES', '1');
    await writeFile(join(workPath, 'jobs/cleanup.ts'), '');
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('requires VERCEL_EXPERIMENTAL_NODE_SCHEDULES', async () => {
    vi.stubEnv('VERCEL_EXPERIMENTAL_NODE_SCHEDULES', undefined);
    await expect(
      planScheduleServices({
        schedules: [cleanup],
        workPath,
        files: ['jobs/cleanup.ts'],
      })
    ).rejects.toMatchObject({
      code: 'NODE_SCHEDULES_NOT_ENABLED',
      message:
        'Can\'t build schedule "jobs": Node.js schedules are experimental. Set the environment variable VERCEL_EXPERIMENTAL_NODE_SCHEDULES=1 to build them.',
    });
  });

  it("builds a @vercel/backends service in the schedule's root that runs its entrypoint", async () => {
    const plan = await planScheduleServices({
      schedules: [cleanup],
      workPath,
      files: ['jobs/cleanup.ts'],
    });
    expect(plan.services).toEqual([
      {
        schema: 'experimentalServicesV2',
        name: 'jobs',
        root: 'jobs',
        runtime: 'node',
        entrypoint: 'cleanup.ts',
        builder: {
          src: 'jobs/cleanup.ts',
          use: '@vercel/backends',
          config: {
            zeroConfig: true,
            workspace: 'jobs',
            schedulesEntrypoint: { files: ['cleanup.ts'] },
          },
        },
        functions: {},
      },
    ]);
    // The schedule comes from the service's build.
    expect(plan.targets.size).toBe(0);
    expect(plan.sourceFiles).toEqual(['jobs/cleanup.ts']);
    expect(plan.entrypoints).toEqual([
      { name: 'jobs', root: 'jobs', entrypoint: 'cleanup.ts' },
    ]);
  });

  it('builds every file a pattern matches, except declaration files', async () => {
    await mkdir(join(workPath, 'jobs/billing'));
    const matched = [
      'jobs/digest.ts',
      'jobs/billing/invoice.ts',
      'jobs/cleanup.ts',
    ];
    for (const file of matched) await writeFile(join(workPath, file), '');
    const plan = await planScheduleServices({
      schedules: [{ ...cleanup, entrypoint: '**/*.ts' }],
      workPath,
      files: [...matched, 'jobs/types.d.ts', 'jobs/readme.md', 'other/x.ts'],
    });
    expect(plan.services[0]).toMatchObject({
      entrypoint: '**/*.ts',
      builder: {
        // The file nearest the root.
        src: 'jobs/cleanup.ts',
        config: {
          schedulesEntrypoint: {
            files: ['billing/invoice.ts', 'cleanup.ts', 'digest.ts'],
          },
        },
      },
    });
    expect(plan.sourceFiles).toEqual([
      'jobs/billing/invoice.ts',
      'jobs/cleanup.ts',
      'jobs/digest.ts',
    ]);
    expect(plan.entrypoints.map(({ entrypoint }) => entrypoint)).toEqual([
      'billing/invoice.ts',
      'cleanup.ts',
      'digest.ts',
    ]);
  });

  // A leading `!` doesn't negate the pattern, which would match every other file.
  it('matches no files with a negated pattern', async () => {
    await expect(
      planScheduleServices({
        schedules: [{ ...cleanup, root: '.', entrypoint: '!*.ts' }],
        workPath,
        files: ['package.json', 'jobs/cleanup.ts'],
      })
    ).rejects.toMatchObject({
      message: expect.stringContaining('`entrypoint` "!*.ts" matches no files'),
    });
  });

  it('rejects a pattern that matches no files', async () => {
    await expect(
      planScheduleServices({
        schedules: [{ ...cleanup, entrypoint: '*.mts' }],
        workPath,
        files: ['jobs/cleanup.ts'],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message:
        'Can\'t build schedule "jobs": `entrypoint` "*.mts" matches no files in `root` "jobs/". Check that .vercelignore doesn\'t exclude them.',
    });
  });

  // `files` only lists the project, so the pattern is matched on disk.
  it('matches a pattern in a root above the project', async () => {
    const projectPath = join(workPath, 'apps/web');
    await mkdir(projectPath, { recursive: true });
    await writeFile(join(workPath, 'jobs/digest.ts'), '');
    await mkdir(join(workPath, 'jobs/.hidden'), { recursive: true });
    await writeFile(join(workPath, 'jobs/.hidden/ignored.ts'), '');
    const plan = await planScheduleServices({
      schedules: [{ ...cleanup, root: '../../jobs', entrypoint: '**/*.ts' }],
      workPath: projectPath,
      repoRootPath: workPath,
      files: [],
    });
    expect(plan.services[0]).toMatchObject({
      root: '../../jobs',
      builder: {
        src: '../../jobs/cleanup.ts',
        config: { schedulesEntrypoint: { files: ['cleanup.ts', 'digest.ts'] } },
      },
    });
  });

  it('rejects a pattern root outside the repository before globbing it', async () => {
    const repoPath = join(workPath, 'repo');
    const projectPath = join(repoPath, 'apps/web');
    const outsidePath = join(workPath, 'outside');
    await mkdir(projectPath, { recursive: true });
    await mkdir(outsidePath, { recursive: true });
    await expect(
      planScheduleServices({
        schedules: [
          { ...cleanup, root: '../../../outside', entrypoint: '**/*.ts' },
        ],
        workPath: projectPath,
        repoRootPath: repoPath,
        files: [],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message:
        'Can\'t build schedule "jobs": `root` "../../../outside" is outside the repository.',
    });
  });

  // A bracketed directory name that exists literally must not expand as a
  // character class and leave the original file unreserved under `api/`.
  it('keeps an existing literal entrypoint with brackets as a single file', async () => {
    await mkdir(join(workPath, 'api/[jobs]'), { recursive: true });
    await mkdir(join(workPath, 'api/j'), { recursive: true });
    await writeFile(join(workPath, 'api/[jobs]/cleanup.ts'), '');
    await writeFile(join(workPath, 'api/j/cleanup.ts'), '');
    const plan = await planScheduleServices({
      schedules: [
        { ...cleanup, root: '.', entrypoint: 'api/[jobs]/cleanup.ts' },
      ],
      workPath,
      files: ['api/[jobs]/cleanup.ts', 'api/j/cleanup.ts'],
    });
    expect(plan.services[0]).toMatchObject({
      entrypoint: 'api/[jobs]/cleanup.ts',
      builder: {
        src: 'api/[jobs]/cleanup.ts',
        config: { schedulesEntrypoint: { files: ['api/[jobs]/cleanup.ts'] } },
      },
    });
    expect(plan.sourceFiles).toEqual(['api/[jobs]/cleanup.ts']);
  });

  // `root` is a literal directory prefix, never part of the glob pattern.
  it('treats glob characters in `root` literally when matching a pattern', async () => {
    await mkdir(join(workPath, 'api/[jobs]'), { recursive: true });
    await mkdir(join(workPath, 'api/j'), { recursive: true });
    await writeFile(join(workPath, 'api/[jobs]/cleanup.ts'), '');
    await writeFile(join(workPath, 'api/j/cleanup.ts'), '');
    const plan = await planScheduleServices({
      schedules: [{ ...cleanup, root: 'api/[jobs]', entrypoint: '*.ts' }],
      workPath,
      files: ['api/[jobs]/cleanup.ts', 'api/j/cleanup.ts'],
    });
    expect(plan.services[0]).toMatchObject({
      root: 'api/[jobs]',
      entrypoint: '*.ts',
      builder: {
        src: 'api/[jobs]/cleanup.ts',
        config: { schedulesEntrypoint: { files: ['cleanup.ts'] } },
      },
    });
    expect(plan.sourceFiles).toEqual(['api/[jobs]/cleanup.ts']);
  });

  it('rejects an entrypoint outside the root', async () => {
    await expect(
      planScheduleServices({
        schedules: [{ ...cleanup, entrypoint: '../cleanup.ts' }],
        workPath,
        files: ['cleanup.ts'],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message:
        'Can\'t build schedule "jobs": `entrypoint` "../cleanup.ts" must be a file inside `root` "jobs/".',
    });
  });

  it.each([
    '{a,../secret}/*.ts',
    '{a,/abs/outside}/*.ts',
    'tasks/{a,../../other}/*.ts',
    'tasks/sub/{a,../../b}/*.ts',
  ])('rejects a brace pattern %j that escapes or traverses `..`', async entrypoint => {
    const projectPath = join(workPath, 'apps/web');
    await mkdir(projectPath, { recursive: true });
    await mkdir(join(workPath, 'jobs/a'), { recursive: true });
    await mkdir(join(workPath, 'secret'), { recursive: true });
    await writeFile(join(workPath, 'jobs/a/ok.ts'), '');
    await writeFile(join(workPath, 'secret/leak.ts'), '');
    await expect(
      planScheduleServices({
        schedules: [{ ...cleanup, root: '../../jobs', entrypoint }],
        workPath: projectPath,
        repoRootPath: workPath,
        files: [],
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message: `Can't build schedule "jobs": \`entrypoint\` "${entrypoint}" must be a file inside \`root\` "../../jobs".`,
    });
  });

  it('rejects a top-level `functions` key that names the entrypoint', async () => {
    await expect(
      planScheduleServices({
        schedules: [cleanup],
        workPath,
        files: ['jobs/cleanup.ts'],
        functions: { 'jobs/cleanup.ts': { maxDuration: 5 } },
      })
    ).rejects.toMatchObject({
      code: 'INVALID_SCHEDULE_SERVICE',
      message: expect.stringContaining(
        'set `maxDuration` and `regions` in its `export const config` instead.'
      ),
    });
  });
});
