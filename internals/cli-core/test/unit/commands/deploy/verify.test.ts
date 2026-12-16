import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'fs-extra';
import { join } from 'path';
import deploy from '../../../../src/commands/deploy';
import output from '../../../../src/output-manager';
import { client } from '../../../mocks/client';
import { setupTmpDir } from '../../../helpers/setup-unit-fixture';
import { defaultProject, useProject } from '../../../mocks/project';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';

vi.mock(
  '../../../../src/util/deploy/verify-deployment',
  async importOriginal => ({
    ...(await importOriginal<
      typeof import('../../../../src/util/deploy/verify-deployment')
    >()),
    verifyDeployment: vi.fn(),
    verifyDeploymentPaths: vi.fn(),
  })
);

import {
  type DeploymentVerification,
  type PathVerification,
  verifyDeployment,
  verifyDeploymentPaths,
} from '../../../../src/util/deploy/verify-deployment';

const verified: DeploymentVerification = {
  url: 'https://report.vercel.app',
  ok: true,
  statusCode: 200,
  size: 46,
  title: 'Q3 report',
  error: null,
};

// A file deploys to the static project named after it.
async function setupLinkedReport(projectSettings: object = {}) {
  const cwd = setupTmpDir();
  const path = join(cwd, 'report.html');
  await fs.writeFile(path, '<title>Q3 report</title>');
  useUser();
  useTeams('team_dummy');
  client.config.currentTeam = 'team_dummy';
  useProject({
    ...defaultProject,
    framework: null,
    buildCommand: '',
    installCommand: '',
    outputDirectory: '.',
    rootDirectory: null,
    name: 'report',
    id: 'static',
    accountId: 'team_dummy',
    ...projectSettings,
  });
  client.cwd = cwd;
  return path;
}

function useDeployment(fields: Record<string, unknown> = {}) {
  const created: unknown[] = [];
  client.scenario.post('/v13/deployments', (req, res) => {
    created.push(req.body);
    res.json({
      id: 'dpl_report',
      readyState: 'READY',
      aliasAssigned: true,
      url: 'report-abc.vercel.app',
      alias: [],
      ...fields,
    });
  });
  return created;
}

/** The results for `--verify-path / --verify-path /api/health`. */
const home: PathVerification = {
  ...verified,
  path: '/',
  url: 'https://report-abc.vercel.app/',
  headers: { 'content-type': 'text/html; charset=utf-8' },
};
const health: PathVerification = {
  path: '/api/health',
  url: 'https://report-abc.vercel.app/api/health',
  ok: true,
  statusCode: 200,
  size: 11,
  title: null,
  error: null,
  headers: { 'content-type': 'application/json' },
};

beforeEach(() => {
  vi.mocked(verifyDeployment).mockReset();
  vi.mocked(verifyDeployment).mockResolvedValue(verified);
  vi.mocked(verifyDeploymentPaths).mockReset();
  vi.mocked(verifyDeploymentPaths).mockResolvedValue([home, health]);
});

afterEach(() => {
  (client as { nonInteractive: boolean }).nonInteractive = false;
  output.initialize({ hideSpinners: false });
  vi.restoreAllMocks();
});

describe('deploy --verify', () => {
  it('loads the deployment URL and adds the result to the JSON', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(0);

    expect(verifyDeployment).toHaveBeenCalledWith(
      client,
      'https://report-abc.vercel.app',
      {
        project: expect.objectContaining({ id: 'static' }),
        org: expect.objectContaining({ id: 'team_dummy' }),
        protectionEnabled: false,
        deploymentUrl: 'https://report-abc.vercel.app',
      }
    );
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.status).toBe('ok');
    expect(payload.deployment.verification).toEqual(verified);
    expect(JSON.stringify(payload.next)).not.toContain(' curl ');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'flag:verify', value: 'TRUE' },
      { key: 'argument:project-path', value: '[REDACTED]' },
      { key: 'target_environment', value: 'preview' },
      { key: 'output:deployment-id', value: 'dpl_report' },
    ]);
  });

  it('loads the production alias for a production deployment', async () => {
    const path = await setupLinkedReport();
    useDeployment({ target: 'production', alias: ['report.vercel.app'] });
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--prod', '--verify');

    expect(await deploy(client)).toBe(0);

    expect(vi.mocked(verifyDeployment).mock.calls[0][1]).toBe(
      'https://report.vercel.app'
    );
    // A bypass secret goes to the generated URL, not to the alias.
    expect(vi.mocked(verifyDeployment).mock.calls[0][2].deploymentUrl).toBe(
      'https://report-abc.vercel.app'
    );
  });

  it.each([
    // Standard Protection leaves the production domain public.
    ['all_except_custom_domains', false],
    ['prod_deployment_urls_and_all_previews', false],
    ['preview', false],
    // All Deployments protects it.
    ['all', true],
  ])('with protection scope %s on a production alias, protectionEnabled is %s', async (deploymentType, protectionEnabled) => {
    const path = await setupLinkedReport({ ssoProtection: { deploymentType } });
    useDeployment({ target: 'production', alias: ['report.example.com'] });
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--prod', '--verify');

    expect(await deploy(client)).toBe(0);

    expect(vi.mocked(verifyDeployment).mock.calls[0][1]).toBe(
      'https://report.example.com'
    );
    expect(vi.mocked(verifyDeployment).mock.calls[0][2]).toMatchObject({
      protectionEnabled,
      deploymentUrl: 'https://report-abc.vercel.app',
    });
  });

  it('treats a preview deployment of a protected project as protected', async () => {
    const path = await setupLinkedReport({
      ssoProtection: { deploymentType: 'all_except_custom_domains' },
    });
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(0);

    expect(vi.mocked(verifyDeployment).mock.calls[0][2]).toMatchObject({
      protectionEnabled: true,
      deploymentUrl: 'https://report-abc.vercel.app',
    });
  });

  it('does not treat a project with only Vercel Passport as protected', async () => {
    // The 401 of Vercel Passport is not the response of Deployment
    // Protection, so the bypass secret has no use here.
    const path = await setupLinkedReport({
      passport: { connectorId: 'scl_123', deploymentType: 'all' },
    });
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(0);

    expect(vi.mocked(verifyDeployment).mock.calls[0][2]).toMatchObject({
      protectionEnabled: false,
    });
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.deployment.deploymentProtection).toEqual(['passport']);
  });

  it('exits 1 with verification_failed when the URL does not load', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const failed = { ...verified, ok: false, statusCode: 500, title: null };
    vi.mocked(verifyDeployment).mockResolvedValue(failed);
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'verification_failed',
      message: 'https://report.vercel.app returned 500.',
      deployment: { id: 'dpl_report', verification: failed },
    });
    expect(payload.next[0].command).toBe(
      'vercel curl https://report.vercel.app'
    );
  });

  it('exits 1 when the URL redirects to the Vercel login page', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const failed = {
      ...verified,
      ok: false,
      statusCode: 302,
      size: 0,
      title: null,
      error: 'The URL redirects to the Vercel login page.',
    };
    vi.mocked(verifyDeployment).mockResolvedValue(failed);
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'verification_failed',
      message:
        "Couldn't verify https://report.vercel.app. The URL redirects to the Vercel login page.",
      deployment: { id: 'dpl_report', verification: failed },
    });
    // `vercel curl` reads the page behind the login.
    expect(payload.next[0].command).toBe(
      'vercel curl https://report.vercel.app'
    );
  });

  it('prints the login redirect as an error in human output', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    vi.mocked(verifyDeployment).mockResolvedValue({
      ...verified,
      ok: false,
      statusCode: 302,
      size: 0,
      title: null,
      error: 'The URL redirects to the Vercel login page.',
    });
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      "Couldn't verify https://report.vercel.app. The URL redirects to the Vercel login page."
    );
    expect(stderr).not.toContain('Verified');
  });

  it('prints the verified URL after Ready in human output', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      '✓ Verified https://report.vercel.app (200, 46 B, "Q3 report")'
    );
    expect(stderr.indexOf('Verified')).toBeGreaterThan(stderr.indexOf('Ready'));
  });

  it.each([
    '--no-wait',
    '--dry',
  ])('rejects %s because there is no ready deployment to load', async flag => {
    const path = await setupLinkedReport();
    const created = useDeployment();
    client.setArgv('deploy', path, '--verify', flag);

    expect(await deploy(client)).toBe(2);

    expect(created).toHaveLength(0);
    expect(verifyDeployment).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(
      `Can't use --verify with ${flag}.`
    );
  });

  it('reports the conflict as JSON for agents', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify', '--no-wait');

    expect(await deploy(client)).toBe(2);

    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
    });
  });

  it('leaves the next steps alone without --verify', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path);

    expect(await deploy(client)).toBe(0);

    expect(verifyDeployment).not.toHaveBeenCalled();
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.deployment.verification).toBeUndefined();
    expect(JSON.stringify(payload.next)).toContain(
      'vercel curl https://report-abc.vercel.app'
    );
  });
});

describe('deploy --verify-path', () => {
  it('loads each path and adds one result for each to the JSON', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv(
      'deploy',
      path,
      '--verify-path',
      '/',
      '--verify-path=/api/health'
    );

    expect(await deploy(client)).toBe(0);

    // The paths turn on `--verify`. The root is loaded only as a path.
    expect(verifyDeployment).not.toHaveBeenCalled();
    expect(verifyDeploymentPaths).toHaveBeenCalledWith(
      client,
      'https://report-abc.vercel.app',
      ['/', '/api/health'],
      {
        project: expect.objectContaining({ id: 'static' }),
        org: expect.objectContaining({ id: 'team_dummy' }),
        protectionEnabled: false,
        deploymentUrl: 'https://report-abc.vercel.app',
      }
    );
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.status).toBe('ok');
    // `verification` keeps its six fields.
    expect(payload.deployment.verification).toEqual({
      url: 'https://report-abc.vercel.app/',
      ok: true,
      statusCode: 200,
      size: 46,
      title: 'Q3 report',
      error: null,
    });
    expect(payload.deployment.verifications).toEqual([home, health]);
    expect(JSON.stringify(payload.next)).not.toContain(' curl ');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'option:verify-path', value: '[REDACTED]' },
      { key: 'argument:project-path', value: '[REDACTED]' },
      { key: 'target_environment', value: 'preview' },
      { key: 'output:deployment-id', value: 'dpl_report' },
    ]);
  });

  it('leaves the JSON of --verify alone', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify');

    expect(await deploy(client)).toBe(0);

    expect(verifyDeploymentPaths).not.toHaveBeenCalled();
    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.deployment.verification).toEqual(verified);
    expect(payload.deployment).not.toHaveProperty('verifications');
  });

  it('exits 1 and reports the failed path first when one path does not load', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const missing: PathVerification = {
      ...health,
      path: '/missing',
      url: 'https://report-abc.vercel.app/missing',
      ok: false,
      statusCode: 404,
    };
    vi.mocked(verifyDeploymentPaths).mockResolvedValue([home, missing, health]);
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv(
      'deploy',
      path,
      '--verify-path',
      '/',
      '--verify-path',
      '/missing',
      '--verify-path',
      '/api/health'
    );

    expect(await deploy(client)).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload).toMatchObject({
      status: 'error',
      reason: 'verification_failed',
      message: 'Verified 2 of 3 paths. 1 failed.',
    });
    expect(payload.deployment.verification).toEqual({
      url: 'https://report-abc.vercel.app/missing',
      ok: false,
      statusCode: 404,
      size: 11,
      title: null,
      error: null,
    });
    expect(payload.deployment.verifications).toEqual([home, missing, health]);
    expect(payload.next[0].command).toBe(
      'vercel curl https://report-abc.vercel.app/missing'
    );
  });

  it('prints one row for each path in human output', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const missing: PathVerification = {
      ...health,
      path: '/missing',
      url: 'https://report-abc.vercel.app/missing',
      ok: false,
      statusCode: 404,
    };
    vi.mocked(verifyDeploymentPaths).mockResolvedValue([home, missing]);
    client.setArgv('deploy', path, '--verify-path=/', '--verify-path=/missing');

    expect(await deploy(client)).toBe(1);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      '✓ Verified https://report-abc.vercel.app/ (200, 46 B, "Q3 report")'
    );
    expect(stderr).toContain(
      'https://report-abc.vercel.app/missing returned 404.'
    );
  });

  it.each([
    ['a path with no slash', 'research.md'],
    ['another host', '//evil.example/steal'],
  ])('refuses %s before it deploys', async (_name, value) => {
    const path = await setupLinkedReport();
    const created = useDeployment();
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv('deploy', path, '--verify-path', value);

    expect(await deploy(client)).toBe(2);

    expect(created).toHaveLength(0);
    expect(verifyDeploymentPaths).not.toHaveBeenCalled();
    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: `Can't use --verify-path ${JSON.stringify(value)}. A path starts with one "/" and names a path of the deployment, such as /api/health.`,
    });
  });

  it('quotes the failed URL in the suggested command', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    vi.mocked(verifyDeploymentPaths).mockResolvedValue([
      {
        ...health,
        path: '/api/items?limit=1&offset=2',
        url: 'https://report-abc.vercel.app/api/items?limit=1&offset=2',
        ok: false,
        statusCode: 500,
      },
    ]);
    (client as { nonInteractive: boolean }).nonInteractive = true;
    client.setArgv(
      'deploy',
      path,
      '--verify-path',
      '/api/items?limit=1&offset=2'
    );

    expect(await deploy(client)).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.message).toBe(
      'https://report-abc.vercel.app/api/items?limit=1&offset=2 returned 500.'
    );
    // A shell must not split the command at `&` or expand `?`.
    expect(payload.next[0].command).toBe(
      "vercel curl 'https://report-abc.vercel.app/api/items?limit=1&offset=2'"
    );
  });

  it('exits 0 and prints one row for each path when every path loads', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    client.setArgv(
      'deploy',
      path,
      '--verify-path',
      '/',
      '--verify-path',
      '/api/health'
    );

    expect(await deploy(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain(
      '✓ Verified https://report-abc.vercel.app/ (200, 46 B, "Q3 report")'
    );
    expect(stderr).toContain(
      '✓ Verified https://report-abc.vercel.app/api/health (200, 11 B)'
    );
  });

  it('adds verifications to the JSON of --json on a failure', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const missing: PathVerification = {
      ...health,
      path: '/missing',
      url: 'https://report-abc.vercel.app/missing',
      ok: false,
      statusCode: 404,
    };
    vi.mocked(verifyDeploymentPaths).mockResolvedValue([home, missing]);
    client.setArgv(
      'deploy',
      path,
      '--verify-path=/',
      '--verify-path=/missing',
      '--json'
    );

    expect(await deploy(client)).toBe(1);

    const payload = JSON.parse(client.stdout.getFullOutput());
    expect(payload.error).toEqual({
      name: 'VERIFICATION_FAILED',
      message: 'Verified 1 of 2 paths. 1 failed.',
    });
    expect(payload.verification.url).toBe(
      'https://report-abc.vercel.app/missing'
    );
    expect(payload.verifications).toEqual([home, missing]);
  });

  it.each([
    [['--verify-path', '/', '--dry'], "Can't use --verify-path with --dry."],
    [
      ['--verify', '--verify-path', '/', '--no-wait'],
      "Can't use --verify with --no-wait.",
    ],
  ])('rejects %j', async (options, message) => {
    const path = await setupLinkedReport();
    const created = useDeployment();
    client.setArgv('deploy', path, ...options);

    expect(await deploy(client)).toBe(2);

    expect(created).toHaveLength(0);
    expect(verifyDeploymentPaths).not.toHaveBeenCalled();
    expect(client.stderr.getFullOutput()).toContain(message);
  });

  it('names --verify-path when it is used with --no-wait', async () => {
    const path = await setupLinkedReport();
    const created = useDeployment();
    client.setArgv('deploy', path, '--verify-path', '/', '--no-wait');

    expect(await deploy(client)).toBe(2);

    expect(created).toHaveLength(0);
    expect(client.stderr.getFullOutput()).toContain(
      "Can't use --verify-path with --no-wait. --verify-path loads the deployment once it's ready."
    );
  });
});

describe('deploy output for agents', () => {
  function captureProcessStderr() {
    const writes: string[] = [];
    vi.spyOn(process.stderr, 'write').mockImplementation(chunk => {
      writes.push(String(chunk));
      return true;
    });
    return writes;
  }

  it('erases and reprints the URL row when spinners can show', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const writes = captureProcessStderr();
    client.setArgv('deploy', path);

    expect(await deploy(client)).toBe(0);

    expect(writes.join('')).toContain('\u001b[2K');
  });

  it('writes no erase codes or spinner lines when spinners are hidden', async () => {
    const path = await setupLinkedReport();
    useDeployment();
    const writes = captureProcessStderr();
    output.initialize({ hideSpinners: true });
    client.setArgv('deploy', path);

    expect(await deploy(client)).toBe(0);

    expect(writes.join('')).not.toContain('\u001b[');
    const stderr = client.stderr.getFullOutput();
    expect(stderr).not.toContain('Completing');
    expect(stderr.match(/Preview/g)).toHaveLength(1);
  });
});
