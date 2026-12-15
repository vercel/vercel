import { describe, expect, it } from 'vitest';
import stripAnsi from 'strip-ansi';
import { help } from '../../../../src/commands/help';
// Registers command paths, which the [beta] label is looked up by.
import '../../../../src/commands';
import {
  archiveSubcommand,
  disableSubcommand,
  enableSubcommand,
  flagsCommand,
  listSubcommand,
  staleSubcommand,
  updateSubcommand,
} from '../../../../src/commands/flags/command';

describe('flags lifecycle help', () => {
  it('shows the archive message option and example', () => {
    const text = stripAnsi(
      help(archiveSubcommand, {
        stream: { isTTY: false },
        parent: flagsCommand,
        columns: 80,
      })
    ).replace(/\s+/g, ' ');

    expect(text).toContain('--message <TEXT>');
    expect(text).toContain('Attach a revision message when archiving the flag');
    expect(text).toContain(
      'vercel flags archive my-feature-flag --message "Removed from code"'
    );
  });

  it('shows the update description option and example', () => {
    const text = stripAnsi(
      help(updateSubcommand, {
        stream: { isTTY: false },
        parent: flagsCommand,
        columns: 80,
      })
    ).replace(/\s+/g, ' ');

    expect(text).toContain('--description <TEXT>');
    expect(text).toContain('an empty value clears it');
    expect(text).toContain(
      'vercel flags update my-feature --description "Gates the new onboarding flow" --message "Refresh description"'
    );
  });

  it.each([
    enableSubcommand,
    disableSubcommand,
  ])('explains that $name preserves targeting', command => {
    const text = stripAnsi(
      help(command, {
        stream: { isTTY: false },
        parent: flagsCommand,
        columns: 80,
      })
    ).replace(/\s+/g, ' ');

    expect(text).toContain(
      'Existing splits, rollouts, rules, and targets are kept but not evaluated.'
    );
    expect(text).toContain('flags targeting enable <flag>');
    expect(text).not.toContain('use-targeting');
    expect(text).not.toContain('replaces its default split or rollout');
  });

  it('marks stale and cleanup as beta in flags help', () => {
    const lines = stripAnsi(
      help(flagsCommand, { stream: { isTTY: false }, columns: 200 })
    ).split('\n');
    const row = (name: string) =>
      lines.find(line => new RegExp(`^\\s+${name}\\s`).test(line));

    expect(row('stale')).toContain('[beta]');
    expect(row('cleanup <flag>')).toContain('[beta]');
    expect(row('list')).not.toContain('[beta]');
  });

  it('defines the stale reasons and names the single-flag check', () => {
    const text = stripAnsi(
      help(staleSubcommand, {
        stream: { isTTY: false },
        parent: flagsCommand,
        columns: 80,
      })
    ).replace(/\s+/g, ' ');

    expect(text).toContain('--reason <REASON>');
    expect(text).toContain('flags stale --reason redundant');
    expect(text).toContain('Reasons:');
    expect(text).toContain(
      'unused The latest production deployment does not include the flag, and no environment evaluated it during the --stale-after period.'
    );
    expect(text).toContain(
      'redundant The flag passes the flags cleanup checks: production configuration serves one value and has not changed for 3 days; the latest production deployment includes the flag, or reports no flags; every production evaluation in the last 3 days returned that value. The 3-day window does not depend on --stale-after.'
    );
    expect(text).toContain(
      'orphaned The latest production deployment does not include the flag, but production evaluated it in the last 3 days. Another project or backend may still use it.'
    );
    expect(text).toContain(
      'quiet The latest production deployment includes the flag and production serves one value, but production has no evaluations in the last 3 days.'
    );
    expect(text).toContain(
      'referenced The flag is archived, but production still evaluates it and it passes the flags cleanup checks. Remove it from code.'
    );
    expect(text).toContain(
      'deletable The flag is archived, the latest production deployment does not include it, and no environment evaluated it during the --stale-after period. It is safe to delete.'
    );
    expect(text).toContain(
      'Active flags have the reason unused, redundant, orphaned, or quiet. Archived flags have the reason referenced or deletable.'
    );
    // Archived flags can be in the list.
    expect(text).not.toContain('only active flags');
    expect(text).toContain('vercel flags cleanup <FLAG>');
    expect(text).not.toContain('matches the code default');
  });

  it('shows the list --query option and example', () => {
    const text = stripAnsi(
      help(listSubcommand, {
        stream: { isTTY: false },
        parent: flagsCommand,
        columns: 80,
      })
    ).replace(/\s+/g, ' ');

    expect(text).toContain('-q, --query <TEXT>');
    expect(text).toContain('Search flags by slug or description');
    expect(text).toContain('vercel flags list --query checkout');
  });
});
