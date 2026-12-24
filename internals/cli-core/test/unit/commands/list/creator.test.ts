import { beforeAll, describe, expect, it } from 'vitest';
import type { Deployment } from '@vercel-internals/types';
import list, {
  getCreatorName,
  getDeploymentDuration,
} from '../../../../src/commands/list';
import output from '../../../../src/output-manager';
import { parseSpacedTableRow } from '../../../helpers/parse-table';
import { client } from '../../../mocks/client';
import { useDeployment } from '../../../mocks/deployment';
import { defaultProject, useProject } from '../../../mocks/project';
import { useUser } from '../../../mocks/user';

const vercelCli = { uid: 'cl_vercel_cli', type: 'app', name: 'Vercel CLI' };

function useCreatedDeployment(creator: Deployment['creator']) {
  const user = useUser();
  const { project } = useProject({
    ...defaultProject,
    id: 'with-team',
    name: 'with-team',
  });
  const deployment = useDeployment({ creator: user });
  deployment.creator = creator;
  return { project, deployment };
}

async function listRow(projectName: string, url: string) {
  client.setArgv('list', projectName);
  expect(await list(client)).toEqual(0);
  const stderr = client.stderr.getFullOutput();
  const row = stderr.split('\n').find(line => line.includes(url));
  expect(row, stderr).toBeDefined();
  return { row: row!, stderr };
}

describe('list creator', () => {
  beforeAll(() => {
    output.initialize({
      debug: false,
      noColor: false,
      supportsHyperlink: false,
    });
  });

  describe('getCreatorName', () => {
    it.each([
      [
        'a user from an API without creator types',
        { uid: 'u1', username: 'jane' },
        'jane',
      ],
      ['a user', { uid: 'u1', type: 'user', username: 'jane' }, 'jane'],
      ['an app with a name', vercelCli, 'Vercel CLI'],
      [
        'an app from an API without creator names',
        { uid: 'cl_vercel_cli' },
        '',
      ],
      ['an app without a name', { uid: 'cl_vercel_cli', type: 'app' }, ''],
      [
        'an integration with a name',
        { uid: 'oac_1', type: 'integration', name: 'Acme' },
        'Acme',
      ],
    ] as const)('names %s', (_case, creator, expected) => {
      expect(getCreatorName({ creator } as unknown as Deployment)).toEqual(
        expected
      );
    });
  });

  describe('Username column', () => {
    it('shows the username of a user creator', async () => {
      const { project, deployment } = useCreatedDeployment({
        uid: 'u1',
        type: 'user',
        username: 'jane',
      });

      const { row } = await listRow(project.name!, deployment.url);

      expect(parseSpacedTableRow(row).at(-1)).toEqual('jane');
    });

    it('shows the name of an app creator', async () => {
      const { project, deployment } = useCreatedDeployment(
        vercelCli as Deployment['creator']
      );

      const { row, stderr } = await listRow(project.name!, deployment.url);

      expect(parseSpacedTableRow(row).at(-1)).toEqual('Vercel CLI');
      expect(stderr).not.toContain('cl_vercel_cli');
    });

    it('leaves the column blank for an app creator from an API without creator names', async () => {
      const { project, deployment } = useCreatedDeployment({
        uid: 'cl_vercel_cli',
      });

      const { row, stderr } = await listRow(project.name!, deployment.url);

      const cells = parseSpacedTableRow(row);
      expect(cells).toHaveLength(6);
      expect(cells.at(-1)).toEqual(getDeploymentDuration(deployment));
      expect(stderr).not.toContain('undefined');
      expect(stderr).not.toContain('cl_vercel_cli');
    });
  });

  describe('--format json', () => {
    it('passes through the creator type and name', async () => {
      const { project } = useCreatedDeployment(
        vercelCli as Deployment['creator']
      );
      client.setArgv('list', project.name!, '--format', 'json');

      expect(await list(client)).toEqual(0);

      const { deployments } = JSON.parse(client.stdout.getFullOutput());
      expect(deployments[0].creator).toEqual(vercelCli);
    });

    it('adds no creator fields the API did not return', async () => {
      const { project } = useCreatedDeployment({ uid: 'cl_vercel_cli' });
      client.setArgv('list', project.name!, '--format', 'json');

      expect(await list(client)).toEqual(0);

      const { deployments } = JSON.parse(client.stdout.getFullOutput());
      expect(deployments[0].creator).toEqual({ uid: 'cl_vercel_cli' });
    });
  });
});
