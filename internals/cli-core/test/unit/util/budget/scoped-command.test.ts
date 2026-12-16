import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { scopedBudgetCommand } from '../../../../src/util/budget/scoped-command';

describe('scopedBudgetCommand', () => {
  it('pins the resolved team when argv --scope names a different team', () => {
    client.setArgv(
      '--cwd',
      '/tmp',
      '--scope',
      'default-team',
      'budget',
      'set',
      '--amount',
      '500'
    );

    expect(
      stripAnsi(
        scopedBudgetCommand(
          client,
          { id: 'team_selected', slug: 'acme', type: 'team' },
          'budgets'
        )
      )
    ).toBe('`vercel --cwd /tmp --scope acme budgets`');
  });

  it('drops --scope for an organization, which the subcommand already names', () => {
    client.setArgv('--scope', 'default-team', 'billing', 'budgets', 'inspect');

    expect(
      stripAnsi(
        scopedBudgetCommand(
          client,
          { id: 'org_acme', slug: 'acme', type: 'organization' },
          'billing budgets list --organization acme'
        )
      )
    ).toBe('`vercel billing budgets list --organization acme`');
  });
});
