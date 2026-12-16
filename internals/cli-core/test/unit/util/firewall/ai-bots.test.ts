import { describe, expect, it } from 'vitest';
import {
  aiBotsJsonStatus,
  getAiBotsCategories,
  getAiBotsCategoryAction,
  getAiBotsCategoryActionAfterEdit,
} from '../../../../src/util/firewall/ai-bots';

describe('AI Bots categories', () => {
  it('merges catalog and saved categories, sorted, with catalog names', () => {
    expect(
      getAiBotsCategories(
        {
          active: true,
          ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
        },
        { ai_crawlers: { name: 'Crawlers' }, ai_assistants: {} }
      )
    ).toEqual([
      {
        id: 'ai-assistants',
        ruleGroupId: 'ai_assistants',
        name: 'AI Assistants',
      },
      { id: 'ai-crawlers', ruleGroupId: 'ai_crawlers', name: 'Crawlers' },
    ]);
  });

  it('falls back from the group action to the ruleset action to log', () => {
    const ruleset = {
      active: true,
      action: 'deny' as const,
      ruleGroups: {
        ai_crawlers: { active: true, action: 'challenge' as const },
        ai_assistants: { active: false },
      },
    };
    expect(getAiBotsCategoryAction(ruleset, 'ai_crawlers')).toBe('challenge');
    expect(getAiBotsCategoryAction(ruleset, 'ai_assistants')).toBe('allow');
    expect(getAiBotsCategoryAction(ruleset, 'other')).toBe('deny');
    expect(getAiBotsCategoryAction({ active: true }, 'other')).toBe('log');
    expect(getAiBotsCategoryAction({ active: false }, 'other')).toBe('allow');
  });

  it('predicts the action after an edit turns AI Bots on, like the API and proxy', () => {
    // Never configured: the API uses its defaults.
    expect(getAiBotsCategoryActionAfterEdit(undefined, 'ai_assistants')).toBe(
      'log'
    );
    // Off with a saved action: an unsaved category runs it, as the proxy does.
    expect(
      getAiBotsCategoryActionAfterEdit(
        { active: false, action: 'deny' },
        'ai_assistants'
      )
    ).toBe('deny');
    // A saved category without its own action also runs the ruleset's.
    expect(
      getAiBotsCategoryActionAfterEdit(
        {
          active: false,
          action: 'deny',
          ruleGroups: { ai_crawlers: { active: true } },
        },
        'ai_crawlers'
      )
    ).toBe('deny');
    // A saved category keeps its own state.
    expect(
      getAiBotsCategoryActionAfterEdit(
        {
          active: false,
          ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
        },
        'ai_crawlers'
      )
    ).toBe('deny');
  });

  it('reports no ruleset action in JSON once categories are saved', () => {
    expect(
      aiBotsJsonStatus({
        active: true,
        action: 'deny',
        ruleGroups: { ai_crawlers: { active: true, action: 'log' } },
      })
    ).toEqual({
      enabled: true,
      action: null,
      categories: [
        {
          id: 'ai-crawlers',
          ruleGroupId: 'ai_crawlers',
          name: 'AI Crawlers',
          action: 'log',
        },
      ],
    });
    expect(aiBotsJsonStatus({ active: true, action: 'deny' })).toEqual({
      enabled: true,
      action: 'deny',
    });
  });
});
