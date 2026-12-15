import { describe, expect, it } from 'vitest';
import { getCleanupCommand } from '../../../../src/util/flags/cleanup-commands';
import type {
  FlagCleanupCheck,
  FlagCleanupRecommendation,
} from '../../../../src/util/flags/types';

function command(
  recommendation: FlagCleanupRecommendation,
  {
    slug = 'my-feature',
    state = 'active',
    checks = [],
  }: { slug?: string; state?: string; checks?: FlagCleanupCheck[] } = {}
) {
  return getCleanupCommand(recommendation, { slug, state, checks });
}

describe('getCleanupCommand', () => {
  it('has no command for removing the flag from code', () => {
    expect(command({ action: 'remove_from_code', message: '' })).toEqual({});
  });

  it('starts Vercel Agent, asking for confirmation when required', () => {
    expect(command({ action: 'start_agent_cleanup', message: '' })).toEqual({
      args: ['flags', 'cleanup', 'my-feature', '--vercel-agent'],
    });
    expect(
      command({
        action: 'start_agent_cleanup',
        message: '',
        requiresConfirmation: true,
      }).when
    ).toBe(
      'Only after a human confirms cleanup despite the checks that did not pass'
    );
  });

  it('archives and deletes flags', () => {
    expect(command({ action: 'archive', message: '' }).args).toEqual([
      'flags',
      'archive',
      'my-feature',
    ]);
    expect(command({ action: 'delete', message: '' })).toEqual({
      args: ['flags', 'delete', 'my-feature'],
      when: 'Only after a human approves: deletion is permanent',
    });
  });

  it('waits for a pending agent pull request before archiving or deleting', () => {
    expect(
      getCleanupCommand(
        { action: 'archive', message: '' },
        {
          slug: 'my-feature',
          state: 'active',
          checks: [],
          pendingPullRequest: true,
        }
      )
    ).toEqual({
      args: ['flags', 'archive', 'my-feature'],
      when: 'After the pull request is merged and deployed to production',
    });
    expect(
      getCleanupCommand(
        { action: 'delete', message: '' },
        {
          slug: 'my-feature',
          state: 'archived',
          checks: [],
          pendingPullRequest: true,
        }
      ).when
    ).toBe(
      'After the pull request is merged and deployed to production, and only after a human approves: deletion is permanent'
    );
  });

  it('checks again after the time the API returns', () => {
    const after = Date.UTC(2026, 9, 30, 12);
    expect(command({ action: 'wait', message: '', after })).toEqual({
      args: ['flags', 'cleanup', 'my-feature'],
      when: 'After 2026-10-30T12:00:00.000Z',
    });
  });

  it('picks a review command from the check it addresses', () => {
    expect(
      command({ action: 'review', message: '', checkId: 'intent' }).args
    ).toEqual(['flags', 'inspect', 'my-feature']);
    expect(
      command({ action: 'review', message: '', checkId: 'configuration' })
    ).toMatchObject({
      args: [
        'flags',
        'set',
        'my-feature',
        '--environment',
        'production',
        '--variant',
        '<VARIANT>',
      ],
    });
    expect(
      command({ action: 'review', message: '', checkId: 'evaluations' }).args
    ).toEqual([
      'flags',
      'evaluations',
      'my-feature',
      '--since',
      '3d',
      '--group-by',
      'variant',
    ]);
    expect(command({ action: 'review', message: '' })).toEqual({});
  });

  it('re-runs the check when the deployment could not be loaded', () => {
    const recommendation: FlagCleanupRecommendation = {
      action: 'review',
      message: '',
      checkId: 'deployment',
    };

    expect(
      command(recommendation, {
        checks: [{ id: 'deployment', status: 'unavailable', message: '' }],
      }).args
    ).toEqual(['flags', 'cleanup', 'my-feature']);
    expect(
      command(recommendation, {
        state: 'archived',
        checks: [{ id: 'deployment', status: 'warning', message: '' }],
      }).args
    ).toEqual(['flags', 'inspect', 'my-feature']);
  });

  it('uses a placeholder for slugs that are unsafe in commands', () => {
    expect(
      command({ action: 'archive', message: '' }, { slug: 'my feature;rm' })
        .args
    ).toEqual(['flags', 'archive', '<FLAG>']);
  });
});
