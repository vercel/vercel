import { describe, expect, it } from 'vitest';
import {
  buildManagedBotPatch,
  getManagedBotRules,
  parseManagedBotAction,
  resolveManagedBotRuleId,
  suggestedManagedBotAction,
} from '../../../../src/util/firewall/managed-bot-rules';

describe('managed-bot-rules', () => {
  it('resolves reserved slugs, display names, and observability ids', () => {
    expect(resolveManagedBotRuleId('bot-protection')).toEqual('bot-protection');
    expect(resolveManagedBotRuleId('Bot Protection')).toEqual('bot-protection');
    expect(resolveManagedBotRuleId('managed_bot_protection')).toEqual(
      'bot-protection'
    );
    expect(resolveManagedBotRuleId('managed_bot_filter')).toEqual(
      'bot-protection'
    );
    expect(resolveManagedBotRuleId('ai-bots')).toEqual('ai-bots');
    expect(resolveManagedBotRuleId('AI Bots')).toEqual('ai-bots');
    expect(resolveManagedBotRuleId('managed_ai_bots')).toEqual('ai-bots');
    expect(resolveManagedBotRuleId('bot-id')).toEqual('bot-id');
    expect(resolveManagedBotRuleId('rule_001')).toBeUndefined();
  });

  it('defaults to off / allow / basic when unset', () => {
    const rules = getManagedBotRules(null);
    expect(rules.map(r => [r.id, r.action])).toEqual([
      ['bot-protection', 'off'],
      ['ai-bots', 'allow'],
      ['bot-id', 'basic'],
    ]);
  });

  it('reads current actions from config', () => {
    const rules = getManagedBotRules({
      ownerId: 'team',
      projectKey: 'proj',
      id: 'cfg',
      version: 1,
      updatedAt: '',
      firewallEnabled: true,
      rules: [],
      ips: [],
      changes: [],
      botIdEnabled: true,
      managedRules: {
        bot_filter: { active: true, action: 'challenge' },
        ai_bots: { active: true, action: 'deny' },
      },
    });
    expect(rules.map(r => r.action)).toEqual([
      'challenge',
      'deny',
      'deep-analysis',
    ]);
  });

  it('reports Bot Protection as the proxy runs it: Log without a saved action, a saved Deny as Deny', () => {
    const botProtection = (action?: 'deny') =>
      getManagedBotRules({
        ownerId: 'team',
        projectKey: 'proj',
        id: 'cfg',
        version: 1,
        updatedAt: '',
        firewallEnabled: true,
        rules: [],
        ips: [],
        changes: [],
        managedRules: { bot_protection: { active: true, action } },
      })[0].action;
    expect(botProtection()).toEqual('log');
    expect(botProtection('deny')).toEqual('deny');
  });

  it('builds managedRules.update and botId.toggle patches', () => {
    expect(buildManagedBotPatch('bot-protection', 'off')).toEqual({
      action: 'managedRules.update',
      id: 'bot_protection',
      value: { active: false },
    });
    expect(buildManagedBotPatch('ai-bots', 'deny')).toEqual({
      action: 'managedRules.update',
      id: 'ai_bots',
      value: { active: true, action: 'deny' },
    });
    expect(buildManagedBotPatch('bot-id', 'deep-analysis')).toEqual({
      action: 'botId.toggle',
      value: true,
    });
  });

  it('rejects mixed as a mutation action', () => {
    expect(parseManagedBotAction('ai-bots', 'mixed')).toHaveProperty('error');
  });

  it('rejects unknown actions', () => {
    expect(parseManagedBotAction('bot-protection', 'deny')).toEqual({
      error: expect.stringContaining('Invalid action'),
    });
  });

  it('accepts display action labels', () => {
    expect(parseManagedBotAction('bot-id', 'Deep Analysis')).toEqual({
      action: 'deep-analysis',
    });
    expect(parseManagedBotAction('ai-bots', 'Deny')).toEqual({
      action: 'deny',
    });
  });

  it('suggests a different action than the current one', () => {
    expect(
      suggestedManagedBotAction({
        id: 'bot-protection',
        name: 'Bot Protection',
        action: 'challenge',
      })
    ).toEqual('log');
    expect(
      suggestedManagedBotAction({
        id: 'ai-bots',
        name: 'AI Bots',
        action: 'allow',
      })
    ).toEqual('deny');
  });
});
