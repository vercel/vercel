import { describe } from 'vitest';
import { listFiles } from '../../../src/files.ts';
import { projectDir } from '../../../src/link.ts';
import { uniqueName } from '../../../src/names.ts';
import {
  readLink,
  readProjectJson,
  writeLink,
} from '../../../src/project-link.ts';
import { expectApiWrites, requestLines } from '../../../src/requests.ts';
import { expect, test } from '../../../src/test.ts';
import {
  builtIn,
  filesBesideOutput,
  INDEX_HTML,
  STATIC_PROJECT,
} from './setup.ts';

// What `vercel build` does when the folder has no project settings
// (src/commands/build/index.ts). Without `--yes`: `--non-interactive`
// prints `project_settings_required` JSON, no TTY is an error, and a TTY
// links an unlinked folder through `ensureLink('build', …)` with
// `pullEnv: false`, then asks before pulling. `--yes` is in link.test.ts.
//
// Ports the settings tests of test/build-integration/index.test.ts.

const PULL_PROMPT =
  'No Project Settings found locally. Run `vercel pull` for retrieving them?';

/** The fixture's global flags, which suggested commands repeat. */
function withoutFixtureFlags(command: string): string {
  return command.replace(/ --api \S+/, '').replace(/ --global-config \S+/, '');
}

// The fixture runs the CLI with `--api <url> --token <token>`. A suggested
// command that repeats `--api` has `--token VERCEL_TOKEN` where the token was,
// so following it can't authenticate to that API with a different token.
const TOKEN_PLACEHOLDER = '--token VERCEL_TOKEN';

interface SettingsRequired {
  status: string;
  reason: string;
  message: string;
  next: { command: string; when: string }[];
}

describe('build without project settings', () => {
  test('prints project_settings_required JSON under --non-interactive', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('build-ni');
    await login({ project: { name, ...STATIC_PROJECT } });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.run(['build', '--non-interactive'], {
      cwd,
      scope: null,
    });
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as SettingsRequired;
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'project_settings_required',
      message:
        'No project settings found locally. Run pull to retrieve them, or re-run with --yes to pull automatically.',
    });
    expect(
      payload.next.map(n => [withoutFixtureFlags(n.command), n.when])
    ).toEqual([
      [
        `vercel pull --yes --environment preview --non-interactive ${TOKEN_PLACEHOLDER}`,
        'retrieve project settings',
      ],
      [
        `vercel build --yes --environment preview --non-interactive ${TOKEN_PLACEHOLDER}`,
        're-run build after pull',
      ],
    ]);
    // Nothing links: the settings check comes before any project lookup.
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 200']);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test.for([
    { targetFlag: '--prod', target: 'production' },
    { targetFlag: '--environment=staging', target: 'staging' },
    { targetFlag: '--target=staging', target: 'staging' },
  ])('keeps --project, --scope and $targetFlag in the recovery commands', async ({
    targetFlag,
    target,
  }, { login, cli, tmpDir }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-ni-project'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);

    const r = await cli.run(
      [
        'build',
        '--non-interactive',
        `--project=${project.name}`,
        targetFlag,
        `--scope=${team.slug}`,
      ],
      // The driver's default `--scope` steps aside for the `--scope=` above.
      { cwd }
    );
    expect(r.exitCode, r.stderr).toBe(1);
    const payload = JSON.parse(r.stdout) as SettingsRequired;
    expect(payload.reason).toBe('project_settings_required');
    // The global flags come first, then `--project`.
    expect(payload.next.map(n => withoutFixtureFlags(n.command))).toEqual([
      `vercel pull --yes --environment ${target} --non-interactive --scope=${team.slug} ${TOKEN_PLACEHOLDER} --project=${project.name}`,
      `vercel build --yes --environment ${target} --non-interactive --scope=${team.slug} ${TOKEN_PLACEHOLDER} --project=${project.name}`,
    ]);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('requires pull --yes without a TTY', async ({ login, cli, tmpDir }) => {
    const name = uniqueName('build-notty');
    await login({ project: { name, ...STATIC_PROJECT } });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.run(['build'], { cwd, scope: null });
    expect(r.exitCode, r.stderr).toBe(1);
    expect(r.stderr).toContain(
      'Error: [BUILD_PROJECT_SETTINGS_REQUIRED] No Project Settings found locally.\nFix: Run `vercel pull --yes` to retrieve them.'
    );
    expect(requestLines(r.requests)).toEqual(['GET /v2/user 200']);
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual(['index.html']);
  });

  test('links an unlinked folder, then pulls when the prompt is accepted', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('build-tty');
    const { team, project } = await login({
      project: {
        name,
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    // A single team auto-selects, so the first prompt is the project picker.
    const r = await cli.interact(
      ['build'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?', { timeoutMs: 30_000 });
        await session.waitFor(`${name} (folder name)`);
        session.press('enter');
        await session.waitFor(`Linked          ${team.slug}/${name}`);
        await session.waitFor(PULL_PROMPT);
        session.type('y\n');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Build Completed in .vercel/output');
    expectApiWrites(r, []);
    // `ensureLink` runs with `pullEnv: false`: no `.env.local`.
    expect(filesBesideOutput(cwd)).toEqual([
      '.gitignore',
      '.vercel/.env.preview.local',
      '.vercel/README.txt',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: { framework: null },
    });
    expect(builtIn(cwd)).toBe(true);
  });

  test('keeps the link and stops when the pull prompt is declined', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const name = uniqueName('build-decline');
    const { team, project } = await login({
      project: {
        name,
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), name, INDEX_HTML);

    const r = await cli.interact(
      ['build'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor('Which project?', { timeoutMs: 30_000 });
        await session.waitFor(`${name} (folder name)`);
        session.press('enter');
        await session.waitFor(PULL_PROMPT);
        session.type('n\n');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).toContain('Canceled. No Project Settings retrieved.');
    expectApiWrites(r, []);
    expect(listFiles(cwd)).toEqual([
      '.gitignore',
      '.vercel/README.txt',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readLink(cwd)).toEqual({
      orgId: team.id,
      projectId: project.id,
      projectName: name,
    });
  });

  test('asks before pulling for a linked folder', async ({
    login,
    cli,
    tmpDir,
  }) => {
    const { team, project } = await login({
      project: {
        name: uniqueName('build-linked-tty'),
        ...STATIC_PROJECT,
      },
    });
    const cwd = projectDir(tmpDir(), uniqueName('other-folder'), INDEX_HTML);
    writeLink(cwd, { orgId: team.id, projectId: project.id });

    // Already linked, so no link prompts come first.
    const r = await cli.interact(
      ['build'],
      { cwd, scope: null, terminal: true },
      async session => {
        await session.waitFor(PULL_PROMPT, { timeoutMs: 30_000 });
        session.type('y\n');
      }
    );

    expect(r.exitCode, r.stderr).toBe(0);
    expect(r.stderr).not.toContain('Which project?');
    expectApiWrites(r, []);
    expect(filesBesideOutput(cwd)).toEqual([
      '.vercel/.env.preview.local',
      '.vercel/project.json',
      'index.html',
    ]);
    expect(readProjectJson(cwd)).toMatchObject({
      orgId: team.id,
      projectId: project.id,
      settings: { framework: null },
    });
    expect(builtIn(cwd)).toBe(true);
  });
});
