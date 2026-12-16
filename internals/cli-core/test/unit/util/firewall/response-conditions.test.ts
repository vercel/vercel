import { describe, expect, it } from 'vitest';
import {
  addResponseConditionsToGroups,
  getUnevenResponseConditionsWarning,
  parseResponseConditionFlags,
  setResponseConditions,
  splitSharedResponseConditions,
  validateResponseConditions,
} from '../../../../src/util/firewall/response-conditions';
import { formatConditionCompact } from '../../../../src/util/firewall/format';
import type {
  FirewallCondition,
  FirewallRuleAction,
} from '../../../../src/util/firewall/types';

const path: FirewallCondition = { type: 'path', op: 'eq', value: '/login' };
const status: FirewallCondition = {
  type: 'response_code',
  op: 'eq',
  value: '401',
};

function rateLimit(algo: 'fixed_window' | 'token_bucket'): FirewallRuleAction {
  return {
    mitigate: {
      action: 'rate_limit',
      rateLimit: { algo, window: 60, limit: 5, keys: ['ip'], action: 'deny' },
      redirect: null,
      actionDuration: null,
    },
  };
}

const deny: FirewallRuleAction = {
  mitigate: {
    action: 'deny',
    rateLimit: null,
    redirect: null,
    actionDuration: null,
  },
};

function validationMessage(
  ...args: Parameters<typeof validateResponseConditions>
): string | null {
  return validateResponseConditions(...args)?.message ?? null;
}

describe('validateResponseConditions', () => {
  it('passes a rule without response conditions, whatever its action', () => {
    expect(validationMessage([{ conditions: [path] }], deny)).toBeNull();
  });

  it('passes a fixed window rate limit with a request condition in the group', () => {
    expect(
      validationMessage(
        [{ conditions: [path, status] }],
        rateLimit('fixed_window')
      )
    ).toBeNull();
  });

  it('rejects an action other than rate_limit', () => {
    expect(validationMessage([{ conditions: [path, status] }], deny)).toContain(
      'only supported with the rate_limit action'
    );
  });

  it('rejects token bucket', () => {
    expect(
      validationMessage(
        [{ conditions: [path, status] }],
        rateLimit('token_bucket')
      )
    ).toContain('require the fixed_window rate limit algorithm');
  });

  it('rejects a group that has only response conditions', () => {
    expect(
      validationMessage(
        [{ conditions: [path, status] }, { conditions: [status] }],
        rateLimit('fixed_window')
      )
    ).toContain('also needs a request condition');
  });

  it('passes a group without response conditions next to one with them', () => {
    expect(
      validationMessage(
        [{ conditions: [path, status] }, { conditions: [path] }],
        rateLimit('fixed_window')
      )
    ).toBeNull();
  });
});

describe('addResponseConditionsToGroups', () => {
  it('adds the response conditions to every group', () => {
    const method: FirewallCondition = {
      type: 'method',
      op: 'eq',
      value: 'POST',
    };
    expect(
      addResponseConditionsToGroups(
        [{ conditions: [path] }, { conditions: [method] }],
        [status]
      )
    ).toEqual([
      { conditions: [path, status] },
      { conditions: [method, status] },
    ]);
  });

  it('returns the groups unchanged when there are none to add', () => {
    expect(addResponseConditionsToGroups([{ conditions: [path] }], [])).toEqual(
      [{ conditions: [path] }]
    );
  });
});

describe('formatConditionCompact with response conditions', () => {
  it('labels a status code condition', () => {
    expect(formatConditionCompact(status)).toBe('response status equals 401');
  });

  it('labels a response header condition with its key', () => {
    expect(
      formatConditionCompact({
        type: 'response_header',
        key: 'x-error',
        op: 'ex',
      })
    ).toBe('response header[x-error] exists');
  });
});

describe('splitSharedResponseConditions', () => {
  it('separates the response conditions every group shares', () => {
    expect(
      splitSharedResponseConditions([
        { conditions: [path, status] },
        { conditions: [status, path] },
      ])
    ).toEqual({
      requestGroups: [{ conditions: [path] }, { conditions: [path] }],
      responseConditions: [status],
    });
  });

  it('returns no response conditions for a rule without any', () => {
    expect(splitSharedResponseConditions([{ conditions: [path] }])).toEqual({
      requestGroups: [{ conditions: [path] }],
      responseConditions: [],
    });
  });

  it('returns null when only some groups have the response condition', () => {
    expect(
      splitSharedResponseConditions([
        { conditions: [path, status] },
        { conditions: [path] },
      ])
    ).toBeNull();
  });

  it('returns null when groups have different response conditions', () => {
    const serverError: FirewallCondition = {
      type: 'response_code',
      op: 'gte',
      value: 500,
    };
    expect(
      splitSharedResponseConditions([
        { conditions: [path, status] },
        { conditions: [path, serverError] },
      ])
    ).toBeNull();
  });
});

describe('splitSharedResponseConditions with differently written groups', () => {
  const header: FirewallCondition = {
    type: 'response_header',
    key: 'x-error',
    op: 'ex',
  };

  it('treats the same conditions in another order as shared', () => {
    expect(
      splitSharedResponseConditions([
        { conditions: [path, status, header] },
        { conditions: [path, header, status] },
      ])?.responseConditions
    ).toEqual([status, header]);
  });

  it('treats a status code stored as a number as the same condition', () => {
    expect(
      splitSharedResponseConditions([
        { conditions: [path, status] },
        { conditions: [path, { type: 'response_code', op: 'eq', value: 401 }] },
      ])?.responseConditions
    ).toEqual([status]);
  });
});

describe('validateResponseConditions hint', () => {
  it('says what to change', () => {
    expect(
      validateResponseConditions([{ conditions: [path, status] }], deny)?.hint
    ).toContain('--action rate_limit');
  });
});

describe('getUnevenResponseConditionsWarning', () => {
  it('is null for a rule without response conditions', () => {
    expect(
      getUnevenResponseConditionsWarning([{ conditions: [path] }])
    ).toBeNull();
  });

  it('is null when every group has the same response conditions', () => {
    expect(
      getUnevenResponseConditionsWarning([
        { conditions: [path, status] },
        { conditions: [path, status] },
      ])
    ).toBeNull();
  });

  it('warns when only some groups have the response condition', () => {
    expect(
      getUnevenResponseConditionsWarning([
        { conditions: [path, status] },
        { conditions: [path] },
      ])
    ).toContain('do not have the same response conditions');
  });
});

describe('parseResponseConditionFlags', () => {
  it('parses response conditions', () => {
    expect(
      parseResponseConditionFlags([
        '{"type":"response_code","op":"eq","value":401}',
        '{"type":"response_header","key":"x-error","op":"ex"}',
      ])
    ).toEqual([status, { type: 'response_header', key: 'x-error', op: 'ex' }]);
  });

  it('refuses a request condition', () => {
    expect(
      parseResponseConditionFlags(['{"type":"path","op":"eq","value":"/"}'])
    ).toContain('takes a response condition');
  });

  it('passes on the error for a bad status code', () => {
    expect(
      parseResponseConditionFlags([
        '{"type":"response_code","op":"eq","value":42}',
      ])
    ).toContain('Invalid status code');
  });
});

describe('setResponseConditions', () => {
  it('replaces whatever response conditions the groups had', () => {
    const serverError: FirewallCondition = {
      type: 'response_code',
      op: 'gte',
      value: 500,
    };
    expect(
      setResponseConditions(
        [{ conditions: [path, status] }, { conditions: [path] }],
        [serverError]
      )
    ).toEqual([
      { conditions: [path, serverError] },
      { conditions: [path, serverError] },
    ]);
  });
});

describe('splitSharedResponseConditions with a reordered value list', () => {
  it('treats the same status list in another order as shared', () => {
    const either: FirewallCondition = {
      type: 'response_code',
      op: 'inc',
      value: ['401', '403'],
    };
    const reversed: FirewallCondition = { ...either, value: ['403', '401'] };
    expect(
      splitSharedResponseConditions([
        { conditions: [path, either] },
        { conditions: [path, reversed] },
      ])?.responseConditions
    ).toEqual([either]);
  });
});
