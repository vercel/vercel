import { beforeEach, describe, expect, it } from 'vitest';
import firewall from '../../../../src/commands/firewall';
import type { ManagedRuleConfig } from '../../../../src/util/firewall/types';
import { client } from '../../../mocks/client';
import {
  createConfig,
  lastPatchBody,
  useListFirewallConfigs,
  usePatchDraft,
} from '../../../mocks/firewall';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

const CATALOG = {
  ai_bots: {
    ruleGroups: {
      ai_crawlers: { name: 'AI Crawlers' },
      ai_assistants: { name: 'AI Assistants' },
    },
  },
};

function useAiBots(ruleset?: ManagedRuleConfig, catalog: unknown = CATALOG) {
  useListFirewallConfigs(
    createConfig({ managedRules: ruleset ? { ai_bots: ruleset } : {} })
  );
  usePatchDraft();
  client.scenario.get('/v1/security/firewall/managed-rules', (_req, res) => {
    if (catalog === null) {
      res.status(500).json({ error: { code: 'internal', message: 'boom' } });
    } else {
      res.json(catalog);
    }
  });
}

function update(...args: string[]) {
  client.setArgv('firewall', 'rules', 'update', 'ai-bots', ...args);
  return firewall(client);
}

describe('firewall rules update ai-bots --category', () => {
  beforeEach(() => {
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'firewall-test-project',
      name: 'firewall-test',
    });
    client.cwd = setupUnitFixture('commands/firewall');
    client.stdin.isTTY = false;
  });

  it.each([
    { action: 'allow', value: { ai_crawlers: { active: false } } },
    { action: 'log', value: { ai_crawlers: { active: true, action: 'log' } } },
    {
      action: 'deny',
      value: { ai_crawlers: { active: true, action: 'deny' } },
    },
  ])('stages $action as a rule group patch', async ({ action, value }) => {
    useAiBots({
      active: true,
      ruleGroups: { ai_crawlers: { active: true, action: 'challenge' } },
    });
    expect(
      await update('--category', 'ai-crawlers', '--action', action, '--yes')
    ).toBe(0);
    expect(lastPatchBody).toEqual({
      action: 'managedRuleGroup.update',
      id: 'ai_bots',
      value,
    });
  });

  it('requires --category once the catalog has categories', async () => {
    useAiBots({ active: true, action: 'deny' });
    expect(await update('--action', 'log', '--yes')).toBe(2);
    expect(client.stderr.getFullOutput()).toContain('--category <category>');
    expect(lastPatchBody).toBeNull();
  });

  it('keeps the ruleset --action path when the catalog has no categories', async () => {
    useAiBots({ active: true, action: 'deny' }, { ai_bots: {} });
    expect(await update('--action', 'log', '--yes')).toBe(0);
    expect(lastPatchBody).toEqual({
      action: 'managedRules.update',
      id: 'ai_bots',
      value: { active: true, action: 'log' },
    });
  });

  it('rejects --category when categories are not available', async () => {
    useAiBots({ active: true, action: 'deny' }, { ai_bots: {} });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'log', '--yes')
    ).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'AI Bots categories are not available'
    );
    expect(lastPatchBody).toBeNull();
  });

  it('rejects challenge for a category', async () => {
    useAiBots({ active: true, action: 'deny' });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'challenge')
    ).toBe(2);
    expect(client.stderr.getFullOutput()).toContain(
      'Invalid action "challenge" for AI Crawlers. Use allow, log, deny.'
    );
    expect(lastPatchBody).toBeNull();
  });

  it('stages nothing when the effective action already matches', async () => {
    useAiBots({ active: true, action: 'deny' });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'deny', '--yes')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'No changes detected. AI Crawlers is already Deny.'
    );
    expect(lastPatchBody).toBeNull();
  });

  it('stages Allow over a saved action while AI Bots is off', async () => {
    useAiBots({
      active: false,
      ruleGroups: {
        ai_crawlers: { active: true, action: 'deny' },
        ai_assistants: { active: true, action: 'challenge' },
      },
    });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'allow', '--yes')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).not.toContain('No changes detected');
    expect(client.stderr.getFullOutput()).toContain(
      'Publishing turns AI Bots back on, so AI Assistants action will be set to Challenge.'
    );
    expect(lastPatchBody).toMatchObject({
      action: 'managedRuleGroup.update',
      id: 'ai_bots',
      value: { ai_crawlers: { active: false } },
    });
  });

  it('reports no change for Allow on an unsaved category while AI Bots is off', async () => {
    useAiBots();
    expect(
      await update('--category', 'ai-crawlers', '--action', 'allow', '--yes')
    ).toBe(0);
    // Any category edit turns AI Bots on, so Allow must not stage one.
    expect(client.stderr.getFullOutput()).toContain('No changes detected');
    expect(lastPatchBody).toBeNull();
  });

  it('warns that the other categories run the saved ruleset action once a category edit turns AI Bots on', async () => {
    useAiBots({ active: false, action: 'deny' });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'log', '--yes')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Publishing turns AI Bots back on, so AI Assistants action will be set to Deny.'
    );
  });

  it('labels an unsaved category in the picker with the action the edit compares against', async () => {
    client.stdin.isTTY = true;
    useAiBots({
      active: false,
      action: 'deny',
      ruleGroups: { ai_crawlers: { active: true, action: 'log' } },
    });
    const exitCodePromise = update();
    await expect(client.stderr).toOutput('Category?');
    expect(client.stderr.getFullOutput()).toContain(
      'AI Assistants — Allow (AI Bots is off)'
    );
    expect(client.stderr.getFullOutput()).not.toContain(
      'if AI Bots is enabled'
    );
    client.stdin.write('\n'); // AI Assistants
    await expect(client.stderr).toOutput('Action?');
    client.stdin.write('\x1B[B\x1B[B\n'); // Allow → Deny
    await expect(client.stderr).toOutput('Save AI Assistants → Deny?');
    // Turning AI Bots on changes AI Crawlers too, so the state after is shown.
    const afterAction = client.stderr.getFullOutput().split('Action?').pop();
    expect(afterAction).toMatch(/AI Assistants\s+Deny/);
    client.stdin.write('n\n');
    expect(await exitCodePromise).toBe(0);
    expect(lastPatchBody).toBeNull();
  });

  it('warns under --yes when publishing turns another category back on', async () => {
    useAiBots({
      active: false,
      ruleGroups: {
        ai_crawlers: { active: true, action: 'deny' },
        ai_assistants: { active: true, action: 'challenge' },
      },
    });
    expect(
      await update('--category', 'ai-assistants', '--action', 'log', '--yes')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Publishing turns AI Bots back on, so AI Crawlers action will be set to Deny.'
    );
  });

  it('warns that publishing turns AI Bots on when it was never set up', async () => {
    useAiBots();
    expect(
      await update('--category', 'ai-crawlers', '--action', 'deny', '--yes')
    ).toBe(0);
    expect(client.stderr.getFullOutput()).toContain(
      'Publishing turns AI Bots on, so AI Assistants action will be set to Log.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('back on');
  });

  it('turns AI Bots back on when the category already has the saved action', async () => {
    useAiBots({
      active: false,
      ruleGroups: { ai_crawlers: { active: true, action: 'deny' } },
    });
    expect(
      await update('--category', 'ai-crawlers', '--action', 'deny', '--yes')
    ).toBe(0);
    expect(lastPatchBody).toEqual({
      action: 'managedRuleGroup.update',
      id: 'ai_bots',
      value: { ai_crawlers: { active: true, action: 'deny' } },
    });
    expect(client.stderr.getFullOutput()).not.toContain('No changes detected');
  });

  it('fails when the catalog cannot be read and no categories are saved', async () => {
    useAiBots({ active: true, action: 'deny' }, null);
    expect(
      await update('--category', 'ai-crawlers', '--action', 'log', '--yes')
    ).not.toBe(0);
    expect(lastPatchBody).toBeNull();
  });
});
