import { afterEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import type { Project } from '@vercel-internals/types';
import deploy from '../../../../src/commands/deploy';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { defaultProject, useProject } from '../../../mocks/project';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';

type UploadedFile = { file: string; sha?: string; data?: string };

async function deployFolder(
  files: Record<string, string>,
  settings: Partial<Project> = {}
) {
  const cwd = setupTmpDir();
  for (const [name, content] of Object.entries(files)) {
    await fs.outputFile(join(cwd, name), content);
  }
  useUser();
  useTeams('team_dummy');
  client.config.currentTeam = 'team_dummy';
  useProject({
    ...defaultProject,
    id: 'site',
    name: 'site',
    accountId: 'team_dummy',
    framework: null,
    buildCommand: null,
    outputDirectory: null,
    rootDirectory: null,
    ...settings,
  });
  const requests: { files: UploadedFile[] }[] = [];
  client.scenario.post('/v13/deployments', (req, res) => {
    requests.push(req.body);
    res.json({
      id: 'dpl_folder',
      readyState: 'READY',
      aliasAssigned: true,
      url: 'site.vercel.app',
      alias: [],
    });
  });
  client.cwd = cwd;
  // The CLI reads `vercel.json` at startup; the mock client starts empty.
  if (files['vercel.json']) {
    client.localConfig = JSON.parse(files['vercel.json']);
  }
  client.setArgv('deploy', '--project', 'site', '--yes', '--no-wait');
  expect(await deploy(client)).toBe(0);
  expect(requests).toHaveLength(1);
  return requests[0].files;
}

const names = (files: UploadedFile[]) =>
  files.map(file => file.file).sort((a, b) => a.localeCompare(b));

afterEach(() => {
  vi.restoreAllMocks();
});

describe('folder deploys of a lone HTML page', () => {
  it('also upload the page as index.html, so / opens it', async () => {
    const files = await deployFolder({
      'report.html': '<h1>report</h1>',
      'style.css': 'h1 {}',
    });

    expect(names(files)).toEqual(['index.html', 'report.html', 'style.css']);
    const content = (name: string) => {
      const file = files.find(f => f.file === name);
      return file?.sha ?? file?.data;
    };
    expect(content('index.html')).toBe(content('report.html'));
  });

  it.each([
    ['a framework', { framework: 'vite' }],
    ['a build command', { buildCommand: './build.sh' }],
    ['an output directory', { outputDirectory: 'site' }],
  ] as const)('upload only the folder when the project has %s', async (_label, settings) => {
    const files = await deployFolder({ 'report.html': 'x' }, settings);
    expect(names(files)).toEqual(['report.html']);
  });

  it('upload only the folder when vercel.json rewrites requests', async () => {
    const files = await deployFolder({
      'report.html': 'x',
      'vercel.json': JSON.stringify({
        rewrites: [{ source: '/', destination: '/report.html' }],
      }),
    });
    expect(names(files)).toEqual(['report.html', 'vercel.json']);
  });

  it('upload only the folder when vercel.json sets a proxy', async () => {
    const files = await deployFolder({
      'report.html': 'x',
      'vercel.json': JSON.stringify({ proxy: { entrypoint: 'gate.js' } }),
    });
    expect(names(files)).not.toContain('index.html');
  });

  it('upload only the folder when root middleware may guard the page', async () => {
    const files = await deployFolder({
      'report.html': 'x',
      'middleware.js': 'export default () => {}',
    });
    expect(names(files)).toEqual(['middleware.js', 'report.html']);
  });

  it('follow a vercel.json that clears the project framework', async () => {
    const files = await deployFolder(
      {
        'report.html': 'x',
        'vercel.json': JSON.stringify({ framework: null }),
      },
      { framework: 'vite' }
    );
    expect(names(files)).toEqual(['index.html', 'report.html', 'vercel.json']);
  });
});
