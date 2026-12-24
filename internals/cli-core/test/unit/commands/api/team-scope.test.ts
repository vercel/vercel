import { describe, expect, it } from 'vitest';
import {
  getTeamScopeMode,
  rejectsTeamId,
  shouldUseCurrentTeam,
} from '../../../../src/commands/api/team-scope';

describe('getTeamScopeMode', () => {
  it.each([
    ['GET', '/v1/organizations'],
    ['GET', '/v1/organizations/org_123'],
    ['PATCH', '/v1/organizations/org_123'],
    ['GET', '/v1/organizations/org_123/teams?cursor=abc'],
    ['DELETE', '/v1/organizations/org_123/teams/team_456'],
    ['GET', '/v1/organizations/org_123/members'],
    ['POST', '/v1/organizations/org_123/admin/invites'],
    ['GET', '/v1/organizations/org_123/budgets'],
    ['GET', '/v2/organizations/org_123/budget-spend'],
    ['GET', '/v2/billing/charges?orgId=org_123'],
    ['GET', '/v2/budgets?orgId=org_123'],
    ['DELETE', '/v1/user'],
    ['DELETE', '/www/user'],
    ['GET', '/v6/user/tokens'],
    ['GET', '/v6/user/tokens?limit=20'],
    ['GET', '/v10/user/tokens'],
    ['GET', '/v5/user/tokens/tok_123'],
    ['GET', '/v5/user/tokens/current'],
    ['DELETE', '/v3/user/tokens'],
    ['GET', '/login/oauth/userinfo'],
    ['GET', '/v1/deployments/user-access'],
  ])('returns rejected for %s %s', (method, url) => {
    expect(getTeamScopeMode(url, method)).toBe('rejected');
    expect(rejectsTeamId(url, method)).toBe(true);
    expect(shouldUseCurrentTeam(url, method, false)).toBe(false);
    expect(shouldUseCurrentTeam(url, method, true)).toBe(false);
  });

  it.each([
    ['GET', '/v2/user'],
    ['GET', '/user'],
    ['PATCH', '/www/user'],
    ['GET', '/v5/user/tokens'],
    ['GET', '/v5/user/tokens?limit=20'],
    ['GET', '/v4/user/tokens'],
    ['GET', '/user/tokens'],
    ['DELETE', '/v3/user/tokens/tok_123'],
    ['GET', '/v2/user/emails'],
    ['GET', '/v2/teams'],
    ['GET', '/v1/teams'],
    ['POST', '/v1/teams'],
  ])('returns optional for %s %s', (method, url) => {
    expect(getTeamScopeMode(url, method)).toBe('optional');
    expect(rejectsTeamId(url, method)).toBe(false);
    expect(shouldUseCurrentTeam(url, method, false)).toBe(false);
    expect(shouldUseCurrentTeam(url, method, true)).toBe(true);
  });

  it.each([
    ['POST', '/v1/organizations'],
    ['POST', '/v3/user/tokens'],
    ['POST', '/v3/user/tokens/'],
    ['POST', '/user/tokens'],
    ['POST', '/v6/user/tokens'],
    ['GET', '/v2/user/permissions'],
    ['POST', '/v2/user/permissions/required-access'],
    ['GET', '/v2/user/employee-session'],
    ['GET', '/v2/user/authenticate'],
    ['GET', '/v2/teams/team_123'],
    ['PATCH', '/v2/teams/team_123'],
    ['GET', '/v2/budgets'],
    ['GET', '/v2/budgets?orgId='],
    ['GET', '/v9/projects'],
    ['GET', '/v1/backoffice/organizations/org_123'],
  ])('returns required for %s %s', (method, url) => {
    expect(getTeamScopeMode(url, method)).toBe('required');
    expect(rejectsTeamId(url, method)).toBe(false);
    expect(shouldUseCurrentTeam(url, method, false)).toBe(true);
    expect(shouldUseCurrentTeam(url, method, true)).toBe(true);
  });
});
