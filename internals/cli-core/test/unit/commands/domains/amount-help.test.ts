import { describe, expect, it } from 'vitest';
import {
  buySubcommand,
  renewSubcommand,
} from '../../../../src/commands/domains/command';
import { domainSubcommand } from '../../../../src/commands/buy/command';

// Agents read "Price a person approved" as a spending cap and passed the
// approved maximum (`--amount 20.00`) instead of the price. The help must say
// that the amount is the exact price, and how to get it.
describe('--amount help for domain charges', () => {
  it.each([
    ['domains buy', buySubcommand, 'purchase'],
    ['buy domain', domainSubcommand, 'purchase'],
    ['domains renew', renewSubcommand, 'renewal'],
  ] as const)('%s says the amount is the exact %s price', (_name, command, kind) => {
    const amount = command.options.find(option => option.name === 'amount');
    expect(amount?.description).toContain(`Exact ${kind} price`);
    expect(amount?.description).toContain('Not a maximum');
    expect(amount?.description).toContain('vercel domains price <domain>');
    expect(amount?.description).not.toContain('Price a person approved');
  });

  it.each([
    ['domains buy', buySubcommand],
    ['buy domain', domainSubcommand],
    ['domains renew', renewSubcommand],
  ] as const)('%s shows how to get the price before the agent example', (_name, command) => {
    const values = command.examples.map(example => example.value);
    const priceStep = values.findIndex(value =>
      value.endsWith('domains price example.com')
    );
    const agentStep = values.findIndex(value => value.includes('--amount'));
    expect(priceStep).toBeGreaterThanOrEqual(0);
    expect(priceStep).toBeLessThan(agentStep);
  });
});
