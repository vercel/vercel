import { describe, expect, it, vi } from 'vitest';
import {
  alertsSubcommand,
  inspectSubcommand,
  listSubcommand,
  removeSubcommand,
  setSubcommand,
} from '../../../../src/commands/budget/command';
import {
  BUDGET_SCOPES,
  OPTION_SCOPES,
  isBudgetScope,
  isPerEntityScope,
  scopeCanPause,
} from '../../../../src/util/budget/scopes';
import { trackScopeOptions } from '../../../../src/util/budget/track-scope-options';

describe('budget scopes', () => {
  it('lists every scope, team first', () => {
    expect(BUDGET_SCOPES).toEqual([
      'team',
      'organization',
      'project',
      'product',
    ]);
    expect(OPTION_SCOPES).toEqual(['organization', 'project', 'product']);
  });

  it('recognizes only known scopes', () => {
    expect(BUDGET_SCOPES.every(isBudgetScope)).toBe(true);
    expect(isBudgetScope('environment')).toBe(false);
    expect(isBudgetScope('toString')).toBe(false);
    expect(isBudgetScope(undefined)).toBe(false);
  });

  it('keys project and product budgets by scopeId', () => {
    expect(BUDGET_SCOPES.filter(isPerEntityScope)).toEqual([
      'project',
      'product',
    ]);
  });

  it('treats a scope the API adds later as per-entity', () => {
    expect(isPerEntityScope('environment')).toBe(true);
  });

  it('lets team, project, and product budgets pause', () => {
    expect(BUDGET_SCOPES.filter(scopeCanPause)).toEqual([
      'team',
      'project',
      'product',
    ]);
  });

  describe.each([
    ['inspect', inspectSubcommand],
    ['set', setSubcommand],
    ['rm', removeSubcommand],
    ['ls', listSubcommand],
    ['alerts', alertsSubcommand],
  ])('%s', (_name, subcommand) => {
    const names = subcommand.options.map(option => option.name as string);

    it('takes an option for every scope but team', () => {
      for (const scope of OPTION_SCOPES) {
        expect(names).toContain(scope);
      }
      expect(names).not.toContain('team');
    });
  });

  it('offers --type, with every scope, only where whole scopes are listed', () => {
    for (const subcommand of [listSubcommand, alertsSubcommand]) {
      const type = subcommand.options.find(option => option.name === 'type');
      for (const scope of BUDGET_SCOPES) {
        expect(type?.description).toContain(scope);
      }
    }
    for (const subcommand of [
      inspectSubcommand,
      setSubcommand,
      removeSubcommand,
    ]) {
      expect(subcommand.options.map(option => option.name)).not.toContain(
        'type'
      );
    }
  });

  it('tracks each scope option with its own telemetry method', () => {
    const telemetry = {
      trackCliOptionOrganization: vi.fn(),
      trackCliOptionProject: vi.fn(),
      trackCliOptionProduct: vi.fn(),
    };
    trackScopeOptions(telemetry, { '--project': 'web' });
    expect(telemetry.trackCliOptionProject).toHaveBeenCalledWith('web');
    expect(telemetry.trackCliOptionOrganization).toHaveBeenCalledWith(
      undefined
    );
    expect(telemetry.trackCliOptionProduct).toHaveBeenCalledWith(undefined);
  });
});
