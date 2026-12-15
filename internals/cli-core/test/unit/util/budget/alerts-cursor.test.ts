import { describe, expect, it } from 'vitest';
import {
  decodeBudgetAlertsCursor,
  encodeBudgetAlertsCursor,
} from '../../../../src/util/budget/alerts-cursor';
import type { BudgetQuery } from '../../../../src/util/budget/api';

const encode = (raw: unknown) =>
  Buffer.from(JSON.stringify(raw)).toString('base64url');

describe('budget alerts cursor', () => {
  it('round-trips the cursor, team, and time window', () => {
    const value = {
      cursor: 'cur_2',
      teamId: 'team_1',
      since: 1,
      until: 2,
    };
    expect(decodeBudgetAlertsCursor(encodeBudgetAlertsCursor(value))).toEqual({
      valid: true,
      value,
    });
  });

  it.each<[BudgetQuery]>([
    [{ scope: ['team', 'project'] }],
    [{ scope: 'project', scopeId: 'prj_1' }],
    [{ scope: 'organization' }],
  ])('round-trips the selector %j', selector => {
    const value = { cursor: 'cur_2', teamId: 'team_1', selector };
    expect(
      decodeBudgetAlertsCursor(encodeBudgetAlertsCursor(value))
    ).toMatchObject({ valid: true, value: { selector } });
  });

  it('round-trips an organization cursor with its orgId', () => {
    const value = {
      cursor: 'cur_2',
      teamId: 'org_acme',
      owner: 'organization' as const,
      selector: { scope: 'organization' as const, orgId: 'org_acme' },
    };
    expect(decodeBudgetAlertsCursor(encodeBudgetAlertsCursor(value))).toEqual({
      valid: true,
      value,
    });
  });

  it('passes through a missing cursor', () => {
    expect(decodeBudgetAlertsCursor(undefined)).toEqual({
      valid: true,
      value: undefined,
    });
  });

  it.each([
    ['text that is not JSON', 'not-json'],
    ['a JSON number', encode(1)],
    ['JSON null', encode(null)],
    ['no API cursor', encode({ t: 'team_1' })],
    ['no team', encode({ c: 'cur_2' })],
    ['a non-numeric since', encode({ c: 'cur_2', t: 'team_1', s: 'x' })],
    ['a non-numeric until', encode({ c: 'cur_2', t: 'team_1', u: 'x' })],
    ['an unknown scope', encode({ c: 'cur_2', t: 'team_1', sc: 'galaxy' })],
    ['an unknown owner', encode({ c: 'cur_2', t: 'team_1', o: 'galaxy' })],
    [
      'an organization owner without the organization scope',
      encode({ c: 'cur_2', t: 'org_acme', o: 'organization', sc: 'project' }),
    ],
    [
      'an organization owner with a scopeId',
      encode({
        c: 'cur_2',
        t: 'org_acme',
        o: 'organization',
        sc: 'organization',
        si: 'org_acme',
      }),
    ],
    ['an empty scope list', encode({ c: 'cur_2', t: 'team_1', sc: [] })],
    [
      'a scopeId without a scope',
      encode({ c: 'cur_2', t: 'team_1', si: 'prj_1' }),
    ],
    [
      'a scopeId with a scope list',
      encode({ c: 'cur_2', t: 'team_1', sc: ['project'], si: 'prj_1' }),
    ],
  ])('rejects %s', (_name, value) => {
    expect(decodeBudgetAlertsCursor(value)).toMatchObject({
      valid: false,
      code: 'INVALID_NEXT',
    });
  });
});
