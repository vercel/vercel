import { test, expect, beforeEach, afterEach, vi } from 'vitest';
import { getVercelOidcToken } from '@vercel/oidc';
import {
  getCredentials,
  LocalOidcContextError,
  VercelOidcContextError,
} from '../../src/utils/get-credentials.js';

vi.mock('@vercel/oidc', () => ({
  getVercelOidcToken: vi.fn(),
}));

beforeEach(() => {
  vi.mocked(getVercelOidcToken)
    .mockReset()
    .mockRejectedValue(new Error('no OIDC context'));
  vi.stubEnv('VERCEL_OIDC_TOKEN', undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

test('explains how to set up oidc in local', async () => {
  vi.stubEnv('VERCEL_URL', undefined);
  await expect(getCredentials()).rejects.toThrowError(LocalOidcContextError);
});

test('explains how to set up oidc in vercel', async () => {
  vi.stubEnv('VERCEL_URL', 'example.vercel.sh');
  await expect(getCredentials()).rejects.toThrowError(VercelOidcContextError);
});

test.each([
  {},
  { projectId: 'prj_test' },
  { teamId: 'team_test' },
  { projectId: 'prj_test', teamId: 'team_test' },
  { projectId: 'prj_test', teamId: 'team_test', token: undefined },
  { projectId: 'example-app.test', teamId: 'example-team' },
  { projectId: '_app', teamId: 'example-team' },
  { projectId: '-my-app', teamId: 'example-team' },
  { projectId: '.app', teamId: 'example-team' },
])('uses OIDC with scope options %j', async params => {
  const payload = Buffer.from(
    JSON.stringify({ owner_id: 'team_test', project_id: 'prj_test' })
  ).toString('base64url');
  const token = `header.${payload}.signature`;
  vi.mocked(getVercelOidcToken).mockResolvedValue(token);

  await expect(getCredentials(params)).resolves.toEqual({
    token,
    teamId: 'team_test',
    projectId: 'prj_test',
    oidc: { expiresAt: undefined, refresh: expect.any(Function) },
  });
  expect(getVercelOidcToken).toHaveBeenCalledWith({
    team: 'teamId' in params ? params.teamId : undefined,
    project: 'projectId' in params ? params.projectId : undefined,
  });
});

test.each([
  ['projectId', 'invalid/path'],
  ['projectId', 'invalid\\path'],
  ['projectId', ''],
  ['projectId', '.'],
  ['projectId', '..'],
  ['teamId', 'invalid scope'],
  ['teamId', 42],
])('rejects invalid %s %j before OIDC lookup', async (selector, value) => {
  await expect(getCredentials({ [selector]: value })).rejects.toThrow(
    `Invalid ${selector}: expected a Vercel ID or slug`
  );
  expect(getVercelOidcToken).not.toHaveBeenCalled();
});

test('uses complete explicit credentials without OIDC', async () => {
  const credentials = {
    token: 'test-token',
    teamId: 'team_test',
    projectId: 'prj_test',
  };

  await expect(getCredentials(credentials)).resolves.toEqual(credentials);
  expect(getVercelOidcToken).not.toHaveBeenCalled();
});

test.each([
  { token: 'test-token' },
  { token: 'test-token', teamId: 'team_test' },
  { token: 'test-token', projectId: 'prj_test' },
  { token: null, teamId: 'team_test', projectId: 'prj_test' },
])('rejects incomplete explicit credentials %j', async params => {
  await expect(getCredentials(params)).rejects.toThrow(
    'Missing credentials parameters to access the Vercel API'
  );
  expect(getVercelOidcToken).not.toHaveBeenCalled();
});
