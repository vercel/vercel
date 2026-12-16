import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import deploy from '../../../../src/commands/deploy';
import { archiveSuggestionText } from '../../../../src/util/deploy/process-deployment';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { client } from '../../../mocks/client';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';

const limitMessage = 'File size limit exceeded (100 MB)';

const deployArgs = [
  'deploy',
  '--prebuilt',
  '--scope',
  'hobby-scope',
  '--project',
  'static',
];

describe('deploy per-file upload limit', () => {
  beforeEach(async () => {
    useUser();
    const team = useTeam('team_dummy');
    team.slug = 'hobby-scope';
    team.billing = { plan: 'hobby' };
    useProject({
      ...defaultProject,
      name: 'static',
      id: 'static',
      accountId: team.id,
    });
    const cwd = setupTmpDir();
    client.cwd = cwd;
    await fs.outputJson(join(cwd, '.vercel/project.json'), {
      orgId: 'team_dummy',
      projectId: 'static',
    });
    await fs.outputJson(join(cwd, '.vercel/output/config.json'), {
      version: 3,
    });
    await fs.outputFile(
      join(
        cwd,
        '.vercel/output/functions/app.func/image/blobs/sha256',
        'a'.repeat(64)
      ),
      'layer'
    );

    client.scenario.post('/v13/deployments', (req, res) => {
      const file = req.body.files.find(
        ({ file }: { file: string }) =>
          file.includes('/image/blobs/') || file === '.vercel/source.tgz.part1'
      );
      res.status(400).json({
        error: { code: 'missing_files', missing: [file.sha] },
      });
    });
    client.scenario.post('/v2/files', (req, res) => {
      req.resume();
      res.status(400).json({
        error: { code: 'size_limit_exceeded', message: limitMessage },
      });
    });
  });

  it('suggests --archive=tgz', async () => {
    client.setArgv(...deployArgs);
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      `Error: ${limitMessage}\n${archiveSuggestionText}`
    );
  });

  it('suggests --archive=tgz in non-interactive output', async () => {
    client.setArgv(
      ...deployArgs,
      '--non-interactive',
      '--build-env',
      'KEY=secret-value'
    );
    client.nonInteractive = true;
    expect(await deploy(client)).toBe(1);
    const stdout = client.stdout.getFullOutput();
    expect(JSON.parse(stdout)).toMatchObject({
      status: 'error',
      reason: 'missing_archive',
      message: `${limitMessage}\n${archiveSuggestionText}`,
      // The retry is the deploy that failed, with the archive option added.
      next: [
        {
          command: `vercel ${deployArgs.join(' ')} --non-interactive --build-env 'KEY=<VALUE>' --archive=tgz`,
          when: "retry deploy with an archive; replace each <VALUE> with the Environment Variable's value",
        },
      ],
    });
    expect(stdout).not.toContain('secret-value');
  });

  it('does not suggest --archive=tgz when it is already set', async () => {
    client.setArgv(...deployArgs, '--archive=tgz');
    expect(await deploy(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(limitMessage);
    expect(client.stderr.getFullOutput()).not.toContain(archiveSuggestionText);
  });
});
