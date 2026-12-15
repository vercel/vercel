import { execFileSync } from 'child_process';
import { createHash } from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const TEST_TIMEOUT = 15 * 60 * 1000;
vi.setConfig({ testTimeout: TEST_TIMEOUT, hookTimeout: TEST_TIMEOUT });

const API_HOST = process.env.API_HOST || 'api.vercel.com';
const TOKEN = process.env.VERCEL_TOKEN;
const TEAM_ID = process.env.VERCEL_TEAM_ID;

/**
 * Build a fully-qualified API URL, appending the `teamId` query param when
 * `VERCEL_TEAM_ID` is set (matches the CLI e2e helper in helpers/api-fetch.ts).
 */
function apiUrl(p: string, query?: string): string {
  let url = `https://${API_HOST}${p}`;
  const parts = [query, TEAM_ID && `teamId=${TEAM_ID}`].filter(Boolean);
  if (parts.length) url += `?${parts.join('&')}`;
  return url;
}

/**
 * Run curl with `-sS` and return the response body as a string. A dropped
 * connection or a transient API error is retried up to 3 times. The body goes
 * to a file, which curl starts over on each retry: on stdout, a failed
 * response's body would stay in front of the retried one.
 */
function curl(args: string[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'curl-'));
  const out = path.join(dir, 'body');
  try {
    curlNoRetry(['--retry', '3', '--retry-all-errors', '-o', out, ...args]);
    return fs.readFileSync(out, 'utf8');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run curl without retries. Use it for a request that creates a project
 * or deployment: a retry after the API already acted would create a second one.
 */
function curlNoRetry(args: string[]): string {
  return execFileSync('curl', ['-sS', ...args], {
    encoding: 'utf8',
    maxBuffer: 10 * 1024 * 1024,
  });
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

// Negative counterpart to e2e-curl-deploy.test.ts. The positive test creates a
// project implicitly (no framework field) so the API sets
// VERCEL_FIRST_DEPLOYMENT=1 and detection runs, persisting "node". Here the
// project is created explicitly with `framework: null`, which the API treats as
// an intentional opt-out — it does NOT set VERCEL_FIRST_DEPLOYMENT=1, so
// detection is skipped and the framework stays null.
describe('curl-based deployment via Vercel API — explicit no-framework opt-out', () => {
  let tmpDir: string;
  let tarball: string;

  // Each attempt of the test uses a new project name. A vitest retry must not
  // create the project of an earlier attempt again: the API answers with a
  // conflict, and the retry cannot pass.
  const projectNames: string[] = [];
  function newProjectName(): string {
    const name = `curl-deploy-no-fw-${Date.now().toString(36)}-${Math.random()
      .toString(36)
      .slice(2, 8)}`;
    projectNames.push(name);
    return name;
  }

  const CLI_VERSION = process.env.VERCEL_CLI_VERSION;

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'curl-deploy-no-fw-'));
    fs.writeFileSync(
      path.join(tmpDir, 'server.ts'),
      'export default {\n' +
        '  fetch(request: Request) {\n' +
        "    return new Response('Hello from Vercel!');\n" +
        '  }\n' +
        '};\n'
    );

    tarball = path.join(tmpDir, 'project.tgz');
    execFileSync('tar', ['czf', tarball, '-C', tmpDir, 'server.ts']);
    console.log('created tarball at', tarball);
  });

  // Delete the projects of the attempts so runs don't accumulate projects in
  // the team. Delete by name: an attempt can fail before it reads the project
  // id.
  function deleteProjects() {
    for (const name of projectNames.splice(0)) {
      try {
        const body = curl([
          '-X',
          'DELETE',
          apiUrl(`/v9/projects/${encodeURIComponent(name)}`),
          '-H',
          `Authorization: Bearer ${TOKEN}`,
        ]);
        // A successful delete has no body. An attempt that did not create
        // its project gets a "not found" answer here.
        if (body.trim()) console.log(`Delete project ${name}: ${body}`);
      } catch (err) {
        console.log(`Failed to delete project ${name}: ${err}`);
      }
    }
  }

  // Runs after each attempt, so a job that the runner stops during a retry
  // does not leave the projects of the earlier attempts.
  afterEach(() => {
    deleteProjects();
  });

  afterAll(() => {
    deleteProjects();
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('does not run framework detection and leaves framework null for an explicit opt-out', async () => {
    const projectName = newProjectName();
    console.log('project name:', projectName);

    // Create the project explicitly with `framework: null` before deploying.
    // This marks the null as an intentional opt-out, so the API will not set
    // VERCEL_FIRST_DEPLOYMENT=1 and detection is skipped.
    const createBody = curlNoRetry([
      '-X',
      'POST',
      apiUrl('/v1/projects'),
      '-H',
      `Authorization: Bearer ${TOKEN}`,
      '-H',
      'Content-Type: application/json',
      '-d',
      JSON.stringify({
        name: projectName,
        framework: null,
      }),
    ]);
    const createJson = JSON.parse(createBody);
    console.log('project create response:', createBody);
    expect(
      createJson.error,
      `Project creation failed: ${createBody}`
    ).toBeFalsy();
    expect(createJson.id, `Expected project id: ${createBody}`).toBeTruthy();
    const projectId: string = createJson.id;

    const data = fs.readFileSync(tarball);
    const sha = createHash('sha1').update(new Uint8Array(data)).digest('hex');
    const size = data.length;
    console.log('tarball sha:', sha, 'size:', size);
    console.log(
      'VERCEL_CLI_VERSION:',
      CLI_VERSION ? CLI_VERSION : '<unset — build will use published CLI>'
    );

    const uploadBody = curl([
      '-X',
      'POST',
      apiUrl('/v2/files'),
      '-H',
      `Authorization: Bearer ${TOKEN}`,
      '-H',
      'Content-Type: application/octet-stream',
      '-H',
      `x-now-digest: ${sha}`,
      '-H',
      `x-now-size: ${size}`,
      '--data-binary',
      `@${tarball}`,
    ]);
    const uploadJson = JSON.parse(uploadBody);
    expect(uploadJson.error, `File upload failed: ${uploadBody}`).toBeFalsy();

    const payload = {
      name: projectName,
      version: 2,
      files: [{ file: '.vercel/source.tgz.part1', sha, size, mode: 0o666 }],
      build: {
        env: {
          ...(CLI_VERSION && { VERCEL_CLI_VERSION: CLI_VERSION }),
          // Test against a build container image, like
          // test/lib/deployment/now-deploy.js.
          ...(process.env.VERCEL_FORCE_BUILD_IN_HIVE && {
            VERCEL_FORCE_BUILD_IN_HIVE: process.env.VERCEL_FORCE_BUILD_IN_HIVE,
          }),
          ...(process.env.VERCEL_BUILD_CONTAINER_VERSION && {
            VERCEL_BUILD_CONTAINER_VERSION:
              process.env.VERCEL_BUILD_CONTAINER_VERSION,
          }),
        },
      },
    };

    const deployBody = curlNoRetry([
      '-X',
      'POST',
      apiUrl('/v13/deployments', 'skipAutoDetectionConfirmation=1&forceNew=1'),
      '-H',
      `Authorization: Bearer ${TOKEN}`,
      '-H',
      'Content-Type: application/json',
      '-d',
      JSON.stringify(payload),
    ]);
    const deployJson = JSON.parse(deployBody);
    console.log('deployment response:', deployBody);

    expect(
      deployJson.error,
      `Deployment creation failed: ${deployBody}`
    ).toBeFalsy();
    expect(deployJson.id, `Expected deployment id: ${deployBody}`).toBeTruthy();

    const deploymentId = deployJson.id;
    expect(
      deployJson.url,
      `Expected deployment url: ${deployBody}`
    ).toBeTruthy();

    // Poll the deployment until it is READY (or ERROR). Unlike the positive
    // test, we do NOT assert serving at `/`: with detection skipped there is no
    // framework slug, so the zero-config Node builder does not run and the build
    // produces no output. The contract under test is the framework-stays-null
    // assertion below, not that the deployment serves content.
    let readyState: string | undefined;
    for (let i = 0; i < 750; i += 1) {
      const statusBody = curl([
        apiUrl(`/v13/deployments/${encodeURIComponent(deploymentId)}`),
        '-H',
        `Authorization: Bearer ${TOKEN}`,
      ]);
      const statusJson = JSON.parse(statusBody);
      readyState = statusJson.readyState;
      console.log(`[poll ${i}] readyState=${readyState}`);
      if (readyState === 'READY') break;
      expect(readyState, `Deployment failed: ${statusBody}`).not.toBe('ERROR');
      await sleep(1000);
    }
    expect(
      readyState,
      `Deployment did not become READY (last state: ${readyState})`
    ).toBe('READY');

    // Core assertion: detection was skipped, so the explicit opt-out is
    // preserved rather than overwritten with a detected slug.
    const projectBody = curl([
      apiUrl(`/v9/projects/${encodeURIComponent(projectId)}`),
      '-H',
      `Authorization: Bearer ${TOKEN}`,
    ]);
    const projectFramework = JSON.parse(projectBody).framework;
    expect(
      projectFramework,
      `Expected project framework to stay null (explicit opt-out), got: ${projectBody}`
    ).toBeNull();
  });
});
