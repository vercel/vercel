import { describe, expect, it, beforeEach } from 'vitest';
import { client } from '../../../mocks/client';
import { runInteractiveEditLoop } from '../../../../src/commands/firewall/rules/edit-interactive';
import { useUser } from '../../../mocks/user';
import { useTeams } from '../../../mocks/team';
import { projectScope } from '../../../../src/util/firewall/scope';
import type { FirewallRule } from '../../../../src/util/firewall/types';

const DOWN = '\x1B[B';
const UP = '\x1B[A';

const login = { type: 'path', op: 'eq', value: '/login' };
const signin = { type: 'path', op: 'eq', value: '/signin' };
const status401 = { type: 'response_code', op: 'eq', value: '401' };

function rateLimitRule(
  conditionGroup: FirewallRule['conditionGroup']
): FirewallRule {
  return {
    id: 'rule_001',
    name: 'Limit failed logins',
    active: true,
    conditionGroup,
    action: {
      mitigate: {
        action: 'rate_limit',
        rateLimit: {
          algo: 'fixed_window',
          window: 60,
          limit: 5,
          keys: ['ip'],
          action: 'rate_limit',
        },
        redirect: null,
        actionDuration: null,
      },
    },
  };
}

function scopeFor(tier?: 'priority') {
  return projectScope(
    { id: 'firewall-test-project', name: 'firewall-test', tier },
    'team_dummy',
    'dummy-team'
  );
}
const scope = scopeFor('priority');
const nonPriorityScope = scopeFor();

describe('firewall rules edit, interactive', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
  });

  it('adds a response condition to every group of a rate limit rule', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([{ conditions: [login] }, { conditions: [signin] }]),
      scope
    );

    await expect(client.stderr).toOutput('What would you like to edit?');
    expect(client.stderr.getFullOutput()).toContain('2 conditions in 2 groups');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Response conditions
    await expect(client.stderr).toOutput('The rule counts every matching');
    client.stdin.write(`${DOWN}\n`); // Add response condition
    await expect(client.stderr).toOutput('Condition type:');
    client.stdin.write(`${DOWN}\n`); // past the category heading
    await expect(client.stderr).toOutput('Operator:');
    client.stdin.write('\n'); // equals
    await expect(client.stderr).toOutput('Value:');
    client.stdin.write('401\n');
    await expect(client.stderr).toOutput('1. response status equals 401');
    client.stdin.write('\n'); // Done with response conditions
    await expect(client.stderr).toOutput('Response conditions (1 condition)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    const result = await resultPromise;
    expect(result?.conditionGroup).toEqual([
      { conditions: [login, status401] },
      { conditions: [signin, status401] },
    ]);
  });

  it('removes the response condition from every group', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([
        { conditions: [login, status401] },
        { conditions: [signin, status401] },
      ]),
      scope
    );

    await expect(client.stderr).toOutput('Response conditions (1 condition)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Response conditions
    await expect(client.stderr).toOutput('What would you like to do?');
    client.stdin.write(`${DOWN}${DOWN}\n`); // Remove a response condition
    await expect(client.stderr).toOutput('Which response condition to remove?');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput('The rule counts every matching');
    client.stdin.write('\n'); // Done with response conditions
    await expect(client.stderr).toOutput('Response conditions (none)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    const result = await resultPromise;
    expect(result?.conditionGroup).toEqual([
      { conditions: [login] },
      { conditions: [signin] },
    ]);
  });

  it('does not offer response conditions on a rule that is not a rate limit', async () => {
    const rule = rateLimitRule([{ conditions: [login] }]);
    rule.action = {
      mitigate: {
        action: 'deny',
        rateLimit: null,
        redirect: null,
        actionDuration: null,
      },
    };
    const resultPromise = runInteractiveEditLoop(client, rule, scope);

    await expect(client.stderr).toOutput('What would you like to edit?');
    expect(client.stderr.getFullOutput()).not.toContain('Response conditions');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    expect((await resultPromise)?.conditionGroup).toEqual([
      { conditions: [login] },
    ]);
  });
});

describe('firewall rules edit, interactive, on a project without Priority', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
  });

  it('does not offer response conditions on a rate limit rule', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([{ conditions: [login] }]),
      nonPriorityScope
    );

    await expect(client.stderr).toOutput('What would you like to edit?');
    expect(client.stderr.getFullOutput()).not.toContain('Response conditions');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    expect((await resultPromise)?.conditionGroup).toEqual([
      { conditions: [login] },
    ]);
  });

  it('still offers them on a rule that already has one, so it can be removed', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([{ conditions: [login, status401] }]),
      nonPriorityScope
    );

    await expect(client.stderr).toOutput('Response conditions (1 condition)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    expect((await resultPromise)?.conditionGroup).toEqual([
      { conditions: [login, status401] },
    ]);
  });
});

describe('firewall rules edit, interactive, on a token bucket rule', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
  });

  it('does not offer response conditions, since they need fixed window', async () => {
    const rule = rateLimitRule([{ conditions: [login] }]);
    rule.action.mitigate!.rateLimit!.algo = 'token_bucket';
    const resultPromise = runInteractiveEditLoop(client, rule, scope);

    await expect(client.stderr).toOutput('What would you like to edit?');
    expect(client.stderr.getFullOutput()).not.toContain('Response conditions');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    expect((await resultPromise)?.conditionGroup).toEqual([
      { conditions: [login] },
    ]);
  });
});

describe('firewall rules edit, interactive, changing the action', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
  });

  it('removes the response conditions when the rule stops being a rate limit', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([{ conditions: [login, status401] }]),
      scope
    );

    await expect(client.stderr).toOutput('Response conditions (1 condition)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}\n`); // Action
    await expect(client.stderr).toOutput('Action:');
    client.stdin.write(`${UP}${UP}${UP}${UP}\n`); // from Rate Limit up to Deny
    await expect(client.stderr).toOutput('Action duration');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput('Removed the response conditions');
    await expect(client.stderr).toOutput('What would you like to edit?');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    const result = await resultPromise;
    expect(result?.conditionGroup).toEqual([{ conditions: [login] }]);
    expect(result?.action.mitigate?.action).toBe('deny');
  });
});

describe('firewall rules edit, interactive, removing every request condition', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
  });

  it('keeps the response conditions and reattaches them to the next request condition', async () => {
    const resultPromise = runInteractiveEditLoop(
      client,
      rateLimitRule([{ conditions: [login, status401] }]),
      scope
    );

    await expect(client.stderr).toOutput('What would you like to edit?');
    client.stdin.write(`${DOWN}${DOWN}\n`); // Conditions
    await expect(client.stderr).toOutput('Remove a condition');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}\n`); // Remove a condition
    await expect(client.stderr).toOutput('Which condition to remove?');
    client.stdin.write('\n');
    await expect(client.stderr).toOutput('Empty group removed');
    await expect(client.stderr).toOutput('Done with conditions');
    client.stdin.write('\n'); // Done with conditions
    await expect(client.stderr).toOutput('The response conditions are kept');
    await expect(client.stderr).toOutput('Response conditions (1 condition)');

    client.stdin.write(`${DOWN}${DOWN}\n`); // Conditions again
    await expect(client.stderr).toOutput('Add new group (OR)');
    client.stdin.write(`${DOWN}\n`); // Add new group (OR)
    await expect(client.stderr).toOutput('Condition type:');
    client.stdin.write(`${DOWN}\n`); // Request Path, past the category heading
    await expect(client.stderr).toOutput('Operator:');
    client.stdin.write('\n'); // equals
    await expect(client.stderr).toOutput('Value:');
    client.stdin.write('/signin\n');
    await expect(client.stderr).toOutput('1. path equals /signin');
    client.stdin.write('\n'); // Done with conditions
    await expect(client.stderr).toOutput('Conditions (1 condition in 1 group)');
    client.stdin.write(`${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}${DOWN}\n`); // Done

    const result = await resultPromise;
    expect(result?.conditionGroup).toEqual([
      { conditions: [signin, status401] },
    ]);
  });
});
