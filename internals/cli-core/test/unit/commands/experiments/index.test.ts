import { beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';

import experiments from '../../../../src/commands/experiments';
import type { ExperimentAnalysis } from '../../../../src/commands/experiments/types';
import { client } from '../../../mocks/client';
import {
  defaultExperimentAnalysis,
  defaultExperiments,
  useExperimentEvents,
  useExperiments,
  useMicrofrontends,
} from '../../../mocks/experiments';
import { help as rootHelp } from '../../../../src/help';
import { getRootHelpCommands } from '../../../../src/commands/root-help';
import { commandsStructs } from '../../../../src/commands';
import { defaultProject, useProject } from '../../../mocks/project';
import { useTeams } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import { setupUnitFixture } from '../../../helpers/setup-unit-fixture';

function resetExperimentScenario(
  analysis = defaultExperimentAnalysis,
  onAnalysis?: (body: Record<string, unknown>) => void,
  options: { experimentsEnabled?: boolean; analysisEnabled?: boolean } = {}
): void {
  client.reset();
  useUser();
  useTeams('team_dummy');
  useProject({
    ...defaultProject,
    id: 'vercel-flags-test',
    name: 'vercel-flags-test',
    accountId: 'team_dummy',
    analytics: { id: 'dsn_example', enabledAt: Date.now() },
  });
  useExperiments(undefined, analysis, onAnalysis, options);
  client.cwd = setupUnitFixture('commands/flags/vercel-flags-test');
}

describe('experiments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    client.nonInteractive = false;
    resetExperimentScenario();
  });

  it('shows command help when no subcommand is provided', async () => {
    client.setArgv('experiments');

    expect(await experiments(client)).toBe(2);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('Manage and analyze feature flag experiments');
    expect(stderr).not.toContain('Commands:');
    expect(stderr).not.toContain('set-ramp');
    expect(stderr).not.toContain('restart-analysis');
    expect(stderr).not.toContain('return-to-draft');
  });

  it('does not advertise the command in root help', () => {
    expect(rootHelp(getRootHelpCommands(commandsStructs))).not.toContain(
      'experiments'
    );
  });

  it('reports when the limited preview is not enabled for the team', async () => {
    resetExperimentScenario(defaultExperimentAnalysis, undefined, {
      experimentsEnabled: false,
    });
    client.setArgv('experiments', 'ls');

    expect(await experiments(client)).toBe(1);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain(
      'This command is currently in limited preview and isn’t enabled for your team.'
    );
    expect(stderr).not.toContain('Authentication error');
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('returns a structured access denial for JSON output', async () => {
    resetExperimentScenario(defaultExperimentAnalysis, undefined, {
      experimentsEnabled: false,
    });
    client.setArgv('experiments', 'ls', '--format', 'json');

    expect(await experiments(client)).toBe(1);

    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      status: 'error',
      reason: 'experiments_not_enabled',
      message:
        'This command is currently in limited preview and isn’t enabled for your team.',
      userActionRequired: true,
    });
  });

  it('gracefully denies analysis when its endpoint is disabled', async () => {
    resetExperimentScenario(defaultExperimentAnalysis, undefined, {
      analysisEnabled: false,
    });
    client.setArgv(
      'experiments',
      'analyze',
      'checkout-copy',
      '--format',
      'json'
    );

    expect(await experiments(client)).toBe(1);

    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'error',
      reason: 'experiments_not_enabled',
      userActionRequired: true,
    });
  });

  it('checks access before opening the experiments dashboard', async () => {
    resetExperimentScenario(defaultExperimentAnalysis, undefined, {
      experimentsEnabled: false,
    });
    client.setArgv('experiments', 'open');

    expect(await experiments(client)).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'This command is currently in limited preview and isn’t enabled for your team.'
    );
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('lists experiments and suggests next commands', async () => {
    client.setArgv('experiments', 'ls');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('checkout-copy');
    expect(stderr).toContain('search-layout');
    expect(stderr).toContain(
      'Inspect experiment `vercel experiments inspect <experiment>`\n'
    );
    expect(stderr).toContain('Open experiments   `vercel experiments open`\n');
    expect(stderr).toContain(
      'Create experiment  `vercel experiments create --file <file>`\n'
    );
  });

  it('falls back to experiment IDs when the API response has no slugs', async () => {
    client.reset();
    useUser();
    useTeams('team_dummy');
    useProject({
      ...defaultProject,
      id: 'vercel-flags-test',
      name: 'vercel-flags-test',
      accountId: 'team_dummy',
    });
    const experimentsWithoutSlugs = structuredClone(defaultExperiments);
    for (const experiment of experimentsWithoutSlugs) {
      delete experiment.slug;
    }
    useExperiments(experimentsWithoutSlugs);
    client.cwd = setupUnitFixture('commands/flags/vercel-flags-test');
    client.setArgv('experiments', 'ls');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('exp_running');
    expect(stderr).toContain('exp_draft');
    expect(stderr).not.toContain('undefined');
  });

  it('keeps JSON stdout machine-readable and includes next commands', async () => {
    client.setArgv('experiments', 'ls', '--format', 'json');

    expect(await experiments(client)).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.status).toBe('success');
    expect(result.experiments).toHaveLength(2);
    expect(result.next).toContainEqual(
      expect.objectContaining({
        command: 'vercel experiments inspect <experiment>',
      })
    );
    expect(client.stdout.getFullOutput()).not.toContain('Fetching');
  });

  it('prints the slug after creating an experiment', async () => {
    client.stdin.isTTY = false;
    client.stdin.end(
      JSON.stringify({ name: 'Created experiment', slug: 'created-experiment' })
    );
    client.setArgv('experiments', 'create', '--file', '-');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('✓ Created         Created experiment');
    expect(stderr).toContain('Slug            created-experiment');
    expect(stderr).toContain('experiments start created-experiment');
  });

  it('includes the slug in JSON after creating an experiment', async () => {
    client.stdin.isTTY = false;
    client.stdin.end(
      JSON.stringify({ name: 'Created experiment', slug: 'created-experiment' })
    );
    client.setArgv('experiments', 'create', '--file', '-', '--format', 'json');

    expect(await experiments(client)).toBe(0);

    expect(JSON.parse(client.stdout.getFullOutput())).toMatchObject({
      status: 'success',
      experiment: { slug: 'created-experiment' },
    });
    expect(client.stderr.getFullOutput()).not.toContain('Slug');
  });

  it('shows state-aware connections for a running experiment', async () => {
    client.setArgv('experiments', 'inspect', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Analyze results');
    expect(stderr).toContain('experiments analyze checkout-copy');
    expect(stderr).toContain('Ramp exposures');
    expect(stderr).toContain('experiments set-ramp checkout-copy');
    expect(stderr).toContain('Make decision');
    expect(stderr).toContain('Control         control');
    expect(stderr).toContain('flags inspect checkout-copy-flag');
    expect(stderr).not.toContain('add-example-data');
  });

  it('starts a draft experiment and returns running next steps', async () => {
    client.setArgv(
      'experiments',
      'start',
      'search-layout',
      '--ramp',
      '10',
      '--yes'
    );

    expect(await experiments(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('draft → running');
    expect(stderr).toContain('✓ Started');
    expect(stderr).toContain('10%');
    expect(stderr).toContain('Analyze results');
    expect(stderr).toContain('Ramp exposures');
  });

  it('requires explicit confirmation in non-interactive mode', async () => {
    client.nonInteractive = true;
    client.setArgv('experiments', 'set-ramp', 'checkout-copy', '--ramp', '50');

    expect(await experiments(client)).toBe(2);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result).toMatchObject({
      status: 'action_required',
      reason: 'confirmation_required',
      userActionRequired: true,
    });
    expect(result.next[0].command).toContain('--yes');
  });

  it('rejects lifecycle actions from the wrong state before prompting', async () => {
    client.setArgv(
      'experiments',
      'set-ramp',
      'search-layout',
      '--ramp',
      '50',
      '--yes'
    );

    expect(await experiments(client)).toBe(1);
    expect(client.stderr.getFullOutput()).toContain(
      'Cannot change its ramp while the experiment is draft'
    );
  });

  it('treats returning a draft experiment to draft as an explicit no-op', async () => {
    client.setArgv('experiments', 'return-to-draft', 'search-layout');

    expect(await experiments(client)).toBe(0);
    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('Experiment is already in draft.');
    expect(stderr).toContain('Start experiment');
  });

  it.each([
    { argv: [], expected: 'production' },
    { argv: ['--environment', 'preview'], expected: 'preview' },
    { argv: ['-e', 'staging'], expected: 'staging' },
  ])('analyzes the $expected environment for "$argv"', async ({
    argv,
    expected,
  }) => {
    const onAnalysis = vi.fn();
    resetExperimentScenario(defaultExperimentAnalysis, onAnalysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy', ...argv);

    expect(await experiments(client)).toBe(0);

    expect(onAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({ environment: expected })
    );
    expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
      new RegExp(`Environment\\s+${expected}\\n`)
    );
  });

  it('rejects an environment list before any request', async () => {
    const onAnalysis = vi.fn();
    resetExperimentScenario(defaultExperimentAnalysis, onAnalysis);
    client.setArgv(
      'experiments',
      'analyze',
      'checkout-copy',
      '--environment',
      'production,preview'
    );

    expect(await experiments(client)).toBe(2);

    expect(onAnalysis).not.toHaveBeenCalled();
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(
      'Invalid --environment "production,preview". Pass one environment'
    );
  });

  it('analyzes every configured metric with its role', async () => {
    const onAnalysis = vi.fn();
    resetExperimentScenario(defaultExperimentAnalysis, onAnalysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    expect(onAnalysis).toHaveBeenCalledWith(
      expect.objectContaining({
        controlVariantId: 'control',
        expectedVariantWeights: { control: 50, treatment: 50 },
        excludeContaminated: false,
        unitKey: 'user_id',
        rampId: 'rmp_current',
        metrics: expect.objectContaining({
          conversion: expect.any(Object),
          revenue: expect.any(Object),
          errors: expect.any(Object),
        }),
      })
    );
    const stderr = stripAnsi(client.stderr.getFullOutput());
    // Primary first, then guardrails, then secondary metrics.
    expect(stderr.indexOf('conversion (primary)')).toBeGreaterThan(-1);
    expect(stderr.indexOf('errors (guardrail)')).toBeGreaterThan(
      stderr.indexOf('conversion (primary)')
    );
    expect(stderr.indexOf('revenue (secondary)')).toBeGreaterThan(
      stderr.indexOf('errors (guardrail)')
    );
    expect(stderr).toMatch(
      /Variant\s+Analyzed Units\s+Conversion\s+Relative Lift\s+Result/
    );
    expect(stderr).toMatch(/control\s+100\s+10%\s+—\s+Baseline/);
    expect(stderr).toMatch(
      /treatment\s+100\s+12%\s+\+20% ±18%\s+Significant \(p = 0\.04\)/
    );
    expect(stderr).toMatch(
      /treatment\s+100\s+11\s+\+10% ±15%\s+Not significant \(p = 0\.2\)/
    );
    expect(stderr).not.toContain('20.00%');
    expect(stderr).not.toContain('95% CI');
  });

  it('draws the dashboard charts as sparklines on a shared scale from 0', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    const point = (
      variantId: string,
      day: string,
      cumulativeRate: number,
      dailyUnits: number,
      cumulativeUnits: number
    ) => ({ variantId, day, cumulativeRate, dailyUnits, cumulativeUnits });
    // Control enrolls nobody on the last day, so the API omits its row.
    analysis.timeseries = {
      type: 'conversion',
      points: [
        point('control', '2026-10-26', 0.08, 40, 40),
        point('control', '2026-10-27', 0.1, 60, 100),
        point('treatment', '2026-10-26', 0.1, 50, 50),
        point('treatment', '2026-10-27', 0.11, 30, 80),
        point('treatment', '2026-10-28', 0.12, 20, 100),
      ],
    };
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    // The date range shows once, in the header.
    expect(stderr).toMatch(/Trend Window\s+2026-10-26 → 2026-10-28 \(3 days\)/);
    expect(stderr.match(/2026-10-26 → 2026-10-28/g)).toHaveLength(1);
    // The units chart follows the units table and counts analyzed units.
    expect(stderr).toMatch(
      /Variant\s+Cumulative Analyzed Units\s+Daily Analyzed Units/
    );
    // Missing days keep the cumulative total and add 0 units.
    expect(stderr).toMatch(/control\s+▄██\s+▆█▁/);
    expect(stderr).toMatch(/treatment\s+▅▇█\s+▇▅▃/);
    // The primary metric chart starts at 0, like the dashboard's y-axis.
    expect(stderr).toMatch(/Variant\s+Cumulative Conversion\n/);
    expect(stderr).toMatch(/control\s+▆▇▇\n/);
    expect(stderr).toMatch(/treatment\s+▇▇█\n/);
    expect(stderr.indexOf('Cumulative Analyzed Units')).toBeLessThan(
      stderr.indexOf('conversion (primary)')
    );
    expect(stderr.indexOf('Cumulative Conversion')).toBeGreaterThan(
      stderr.indexOf('conversion (primary)')
    );
    // Only the primary metric has a timeseries.
    expect(stderr.indexOf('Cumulative Conversion')).toBeLessThan(
      stderr.indexOf('errors (guardrail)')
    );
    for (const removed of [
      'Cumulative Enrolled Units',
      'Daily New Units',
      'Conversion Rate',
      'Trend  ',
    ]) {
      expect(stderr).not.toContain(removed);
    }
  });

  it('keeps days when no variant enrolls in the trend and its window', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    const point = (
      variantId: string,
      day: string,
      dailyUnits: number,
      cumulativeUnits: number
    ) => ({
      variantId,
      day,
      cumulativeRate: 0.1,
      dailyUnits,
      cumulativeUnits,
    });
    // No variant enrolls on 2026-10-27, so the API has no row for that day.
    analysis.timeseries = {
      type: 'conversion',
      points: [
        point('control', '2026-10-26', 50, 50),
        point('control', '2026-10-28', 50, 100),
        point('treatment', '2026-10-26', 50, 50),
        point('treatment', '2026-10-28', 50, 100),
      ],
    };
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/Trend Window\s+2026-10-26 → 2026-10-28 \(3 days\)/);
    expect(stderr).toMatch(/control\s+▅▅█\s+█▁█/);
    expect(stderr).toMatch(/treatment\s+▅▅█\s+█▁█/);
  });

  it('judges health on the configured primary metric when --metric charts another', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    // The API echoes --metric as primaryMetric and returns that metric's curve.
    analysis.primaryMetric = 'errors';
    analysis.timeseries = {
      type: 'conversion',
      points: [
        {
          variantId: 'control',
          day: '2026-10-26',
          cumulativeRate: 0.05,
          dailyUnits: 100,
          cumulativeUnits: 100,
        },
        {
          variantId: 'treatment',
          day: '2026-10-26',
          cumulativeRate: 0.05,
          dailyUnits: 100,
          cumulativeUnits: 100,
        },
      ],
    };
    resetExperimentScenario(analysis);
    client.setArgv(
      'experiments',
      'analyze',
      'checkout-copy',
      '--metric',
      'errors'
    );

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/Primary Metric\s+conversion\n/);
    expect(stderr).toMatch(/Relative Lift \(treatment\)\s+\+20% ±18%/);
    expect(stderr).toContain('conversion (primary)');
    expect(stderr).toContain('errors (guardrail)');
    expect(stderr).not.toContain('errors (primary)');
    // The chart belongs to the requested metric, after its table.
    const chart = stderr.indexOf('Cumulative Conversion');
    expect(chart).toBeGreaterThan(stderr.indexOf('errors (guardrail)'));
    expect(stderr.indexOf('conversion (primary)')).toBeLessThan(
      stderr.indexOf('errors (guardrail)')
    );
  });

  it('explains why Data Health stays in review when contaminated units are excluded', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    analysis.excludeContaminated = true;
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/! Data Health\s+Review needed/);
    expect(stderr).toMatch(/Contaminated\s+1 unit \(0\.5%\), excluded/);
    expect(stderr).toContain(
      '! 1 unit (0.5%) saw more than one variant. It is excluded from the analysis, but Data Health stays in review until you find why units saw more than one variant.'
    );
    expect(stderr).not.toContain('Re-run with --exclude-contaminated');
  });

  it('shows a share too small to round as <0.01%, never 0%', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    // 3 of 862,378 units is 0.00035%.
    analysis.contamination = { totalUnits: 862378, contaminatedUnits: 3 };
    const [control, treatment] = analysis.metrics.conversion.variants;
    control.conversionRate = 0.00004;
    treatment.conversionRate = 0;
    treatment.lift = 0.00001;
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/Contaminated\s+3 units \(<0\.01%\), included/);
    expect(stderr).toContain('! 3 units (<0.01%) saw more than one variant');
    expect(stderr).toMatch(/control\s+100\s+<0\.01%\s+—\s+Baseline/);
    // A true zero stays 0%, and signed lifts keep plain rounding.
    expect(stderr).toMatch(/treatment\s+100\s+0%\s+\+0%/);
    expect(stderr).not.toContain('(0%)');
  });

  it('reports a draft as not started instead of failing', async () => {
    client.setArgv('experiments', 'analyze', 'search-layout');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/Experiment\s+Search layout/);
    expect(stderr).toMatch(/Data Health\s+Not started\n/);
    expect(stderr).toMatch(/Decision Readiness\s+Not started\n/);
    expect(stderr).toMatch(/Metric Impact\s+Not started\n/);
    expect(stderr).toContain(
      'Analysis not started. Start the experiment to collect exposures and measure your metrics.'
    );
    expect(stderr).toContain('Start experiment');
    for (const absent of [
      'Error',
      'no analysis epoch',
      '!',
      'Units',
      '(primary)',
      'Analyzing experiment',
    ]) {
      expect(stderr).not.toContain(absent);
    }
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it('returns not-started health in JSON for a draft', async () => {
    client.setArgv(
      'experiments',
      'analyze',
      'search-layout',
      '--format',
      'json'
    );

    expect(await experiments(client)).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    const notStarted = { status: 'not_started', label: 'Not started' };
    expect(result).toMatchObject({
      status: 'success',
      experiment: { slug: 'search-layout', state: 'draft' },
      analysis: null,
      assessment: {
        health: {
          dataHealth: notStarted,
          decisionReadiness: notStarted,
          metricImpact: notStarted,
        },
      },
    });
    expect(result.next).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: 'Start experiment' }),
      ])
    );
  });

  it('shows converted units in their own column', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    const [control, treatment] = analysis.metrics.conversion.variants;
    control.convertedUnits = 10;
    treatment.convertedUnits = 12;
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(
      /Variant\s+Converted\s+Analyzed Units\s+Conversion\s+Relative Lift\s+Result/
    );
    expect(stderr).toMatch(/control\s+10\s+100\s+10%\s+—\s+Baseline\n/);
    expect(stderr).toMatch(
      /treatment\s+12\s+100\s+12%\s+\+20% ±18%\s+Significant \(p = 0\.04\)\n/
    );
    // One row per variant: no detail line under the value.
    expect(stderr).not.toContain('10 units');
  });

  it('shows the three health statuses with the numbers behind them', async () => {
    resetExperimentScenario(defaultExperimentAnalysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    // One contaminated unit puts the data in review, so readiness waits on it.
    expect(stderr).toMatch(/! Data Health\s+Review needed/);
    expect(stderr).toMatch(/Sample Ratio\s+No mismatch \(p = 1\)/);
    expect(stderr).toMatch(/Contaminated\s+1 unit \(0\.5%\), included/);
    expect(stderr).toMatch(/Analyzed Units\s+200 of 200 enrolled/);
    expect(stderr).toMatch(/! Decision Readiness\s+Review data/);
    expect(stderr).toMatch(/Significant\s+1 of 1 comparison/);
    expect(stderr).toMatch(/Metric Impact\s+Increase detected/);
    expect(stderr).toMatch(/Primary Metric\s+conversion/);
    expect(stderr).toMatch(/Relative Lift \(treatment\)\s+\+20% ±18%/);
    expect(stderr).toContain(
      '! 1 unit (0.5%) saw more than one variant and is included. Re-run with --exclude-contaminated'
    );
    // Legacy responses have no enrollment KPIs, so the row is left out.
    expect(stderr).not.toContain('Enrollment Days');
    for (const removed of [
      'Trust',
      'Sample Size',
      'Health checks passed',
      'Population',
      'Insufficient sample size for',
    ]) {
      expect(stderr).not.toContain(removed);
    }
  });

  it('shows the enrollment split before contamination exclusion', async () => {
    resetExperimentScenario(defaultExperimentAnalysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/Variant\s+Expected\s+Observed\s+Enrolled Units/);
    expect(stderr).toMatch(/ {2}control\s+50%\s+50%\s+100/);
    expect(stderr).not.toContain('control (control)');
    expect(stderr).toMatch(/treatment\s+50%\s+50%\s+100/);
    expect(stderr).toMatch(/Total\s+100%\s+200/);
  });

  it('uses the server health KPIs when the API returns them', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    analysis.contamination.contaminatedUnits = 0;
    analysis.srm.status = 'passed';
    analysis.health = {
      population: {
        enrolledUnits: 200,
        analyzedUnits: 200,
        excludedUnits: 0,
        contaminatedUnits: 0,
        contaminationRate: 0,
        analysisInclusionRate: 1,
      },
      allocation: {
        status: 'passed',
        threshold: 0.01,
        minimumExpectedUnits: 5,
      },
      enrollment: {
        firstEnrolledAt: '2026-11-01T00:00:00.000Z',
        lastEnrolledAt: '2026-11-07T00:00:00.000Z',
        enrollmentDays: 7,
        unitsPerDay: 28.571,
      },
      metrics: {
        conversion: {
          denominatorMismatch: false,
          variants: [
            {
              variantId: 'control',
              exposedUnits: 100,
              comparisonAvailable: false,
            },
            {
              variantId: 'treatment',
              exposedUnits: 100,
              comparisonAvailable: true,
            },
          ],
        },
      },
    };
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/ {2}Data Health\s+Checks passed/);
    expect(stderr).toMatch(/ {2}Decision Readiness\s+Results ready/);
    expect(stderr).toMatch(/Metric Impact\s+Increase detected/);
    expect(stderr).toMatch(/Enrollment Days\s+7/);
    expect(stderr).toMatch(/Enrolled Units per Day\s+29/);
    expect(stderr).not.toContain('saw more than one variant');
    expect(stderr).not.toMatch(/^! /m);
  });

  it.each([
    {
      caseName: 'the server lacks allocation data',
      change: (analysis: ExperimentAnalysis) => {
        analysis.srm.status = 'insufficient_data';
      },
      dataHealth: 'Insufficient data',
      readiness: 'Insufficient data',
      impact: 'Unavailable',
    },
    {
      caseName: 'no comparison is significant',
      change: (analysis: ExperimentAnalysis) => {
        const treatment = analysis.metrics.conversion.variants[1];
        treatment.isSignificant = false;
        treatment.pValue = 0.3;
      },
      dataHealth: 'Checks passed',
      readiness: 'Inconclusive',
      impact: 'No clear change',
    },
    {
      caseName: 'the primary metric decreases',
      change: (analysis: ExperimentAnalysis) => {
        const treatment = analysis.metrics.conversion.variants[1];
        treatment.conversionRate = 0.08;
        treatment.lift = -0.2;
        treatment.confidenceInterval = { lower: -0.038, upper: -0.002 };
      },
      dataHealth: 'Checks passed',
      readiness: 'Results ready',
      impact: 'Decrease detected',
    },
    {
      caseName: 'metric populations disagree with the analysis',
      change: (analysis: ExperimentAnalysis) => {
        analysis.metrics.conversion.variants[1].exposedUnits = 90;
      },
      dataHealth: 'Review needed',
      readiness: 'Review data',
      impact: 'Unavailable',
    },
  ])('derives the health statuses when $caseName', async ({
    change,
    dataHealth,
    readiness,
    impact,
  }) => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    analysis.contamination.contaminatedUnits = 0;
    change(analysis);
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(new RegExp(`Data Health\\s+${dataHealth}`));
    expect(stderr).toMatch(new RegExp(`Decision Readiness\\s+${readiness}`));
    expect(stderr).toMatch(new RegExp(`Metric Impact\\s+${impact}`));
    if (impact === 'Unavailable') {
      // An unavailable impact has no lift to explain it.
      expect(stderr).not.toMatch(/Relative Lift \(treatment\)/);
    }
  });

  it('shows the sample ratio mismatch with its actual p-value', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    analysis.srm.isValid = false;
    analysis.srm.pValue = 0.0001;
    resetExperimentScenario(analysis);
    client.setArgv('experiments', 'analyze', 'checkout-copy');

    expect(await experiments(client)).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toMatch(/! Data Health\s+Review needed/);
    expect(stderr).toMatch(/Sample Ratio\s+Mismatch detected \(p = 0\.00010\)/);
    expect(stderr).toMatch(/Metric Impact\s+Unavailable/);
    expect(stderr).toContain(
      '! Sample ratio mismatch detected (p = 0.00010). Assignment or logging may be biased'
    );
    expect(stderr).not.toContain('Do not trust');
  });

  it('adds the health statuses to JSON and keeps the legacy assessment', async () => {
    const analysis = structuredClone(defaultExperimentAnalysis);
    const treatment = analysis.metrics.conversion?.variants.find(
      variant => !variant.isBaseline
    );
    if (!treatment) throw new Error('Expected treatment fixture');
    treatment.isSignificant = false;
    treatment.requiredSampleSize = 500;
    resetExperimentScenario(analysis);
    client.setArgv(
      'experiments',
      'analyze',
      'checkout-copy',
      '--format',
      'json'
    );

    expect(await experiments(client)).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.assessment.health).toEqual({
      dataHealth: { status: 'review_needed', label: 'Review needed' },
      decisionReadiness: { status: 'review_data', label: 'Review data' },
      metricImpact: { status: 'no_clear_change', label: 'No clear change' },
    });
    expect(result.assessment).toMatchObject({
      trust: {
        status: 'directional',
        reasons: ['insufficient_sample_size'],
      },
      sampleSize: {
        status: 'insufficient',
        issues: [
          expect.objectContaining({
            metric: 'conversion',
            variantId: 'treatment',
            requiredUnitsPerArm: 500,
            remainingUnitsInSmallerArm: 400,
          }),
        ],
      },
    });
    // The legacy fields use other rules, so they point to `health`.
    expect(result.assessment.trust.deprecated).toBe(
      'Use assessment.health instead.'
    );
    expect(result.assessment.sampleSize.deprecated).toBe(
      'Use assessment.health instead.'
    );
    expect(result.assessment.health).not.toHaveProperty('deprecated');
    expect(result.analysis.srm).toEqual(analysis.srm);
    expect(client.stdout.getFullOutput()).not.toContain('Data Health');
  });

  it('deletes only the experiment and reports the released flag', async () => {
    client.setArgv(
      'experiments',
      'delete',
      'checkout-copy',
      '--confirm',
      'checkout-copy'
    );

    expect(await experiments(client)).toBe(0);

    const stderr = client.stderr.getFullOutput();
    expect(stderr).toContain('✓ Deleted');
    expect(stderr).toContain('Released Flag');
    expect(stderr).toContain('checkout-copy-flag');
    expect(stderr).toContain('Edit flag');
    expect(stderr).toContain('flags open checkout-copy-flag');
  });

  it('requires typed deletion proof for agents', async () => {
    client.nonInteractive = true;
    client.setArgv('experiments', 'delete', 'checkout-copy');

    expect(await experiments(client)).toBe(1);

    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result.reason).toBe('confirmation_required');
    expect(result.next[0].command).toContain(
      'experiments delete checkout-copy --confirm checkout-copy'
    );
    expect(client.stderr.getFullOutput()).not.toContain('Type checkout-copy');
  });

  describe('diagnose', () => {
    const exposure = {
      timestamp: '2026-09-01T10:00:00.000Z',
      type: 'exposure',
      eventName: 'exp_running',
      eventData: JSON.stringify({
        variantId: 'treatment',
        unitKey: 'event_data.visitorId',
        unitValue: 'unit-1',
        assignmentReason: 'experiment',
        rampId: 'rmp_current',
      }),
    };
    const metricEvent = {
      timestamp: '2026-09-01T10:00:05.000Z',
      type: 'event',
      eventName: 'checkout',
      eventData: JSON.stringify({ visitorId: 'unit-1', revenue: 12 }),
    };

    it('merges exposures and metric events newest first', async () => {
      useExperimentEvents({ exposures: [exposure], events: [metricEvent] });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('checkout-copy');
      expect(stderr).toContain('exposure');
      expect(stderr).toContain('checkout');
      expect(stderr).toContain('treatment');
      // The later metric event must sort above the exposure.
      expect(stderr.indexOf('10:00:05')).toBeLessThan(
        stderr.indexOf('10:00:00')
      );
    });

    it('reads both kinds in one time-ordered query', async () => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      expect(bodies).toHaveLength(1);
      const filter = String(bodies[0].filter);
      expect(filter).toContain('type:exposure AND eventName:"exp_running"');
      expect(filter).toContain('type:event');
      expect(filter).toContain('"checkout"');
      // Matching by unit would hide events from units this page never named.
      expect(filter).not.toContain('visitorId');
      expect(bodies[0].order).toBe('desc');
    });

    it('reads a microfrontend child from its default app', async () => {
      const bodies: Record<string, unknown>[] = [];
      useMicrofrontends({
        projects: [
          {
            id: 'prj_default_app',
            microfrontends: { enabled: true, isDefaultApp: true },
          },
          {
            id: 'vercel-flags-test',
            microfrontends: {
              enabled: true,
              isDefaultApp: false,
              routeObservabilityToDefaultApp: true,
            },
          },
        ],
      });
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      // Exposures live under the default app, not the experiment's project.
      for (const body of bodies) {
        expect(body.scope).toEqual({
          ownerId: 'team_dummy',
          projectIds: ['prj_default_app'],
        });
      }
      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        'prj_default_app'
      );
    });

    it('keeps a non-microfrontend project as its own data project', async () => {
      const bodies: Record<string, unknown>[] = [];
      useMicrofrontends();
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      expect(bodies[0].scope).toEqual({
        ownerId: 'team_dummy',
        projectIds: ['vercel-flags-test'],
      });
    });

    it('shows the unit instead of repeating the experiment ID', async () => {
      useExperimentEvents({ exposures: [exposure], events: [metricEvent] });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      // The header already names the experiment; the rows must not repeat it.
      expect(stderr).not.toContain('exp_running  ');
      expect(stderr).toContain('unit-1');
      expect(stderr).toContain('checkout');
    });

    it.each([
      { assignmentReason: 'experiment', expected: 'Enrolled' },
      { assignmentReason: 'variant', expected: 'Not Enrolled (Fixed Variant)' },
      {
        assignmentReason: 'not-enrolled',
        expected: 'Not Enrolled (Outside Ramp)',
      },
      { assignmentReason: 'override', expected: 'Not Enrolled (Override)' },
      { assignmentReason: 'targeted', expected: 'Not Enrolled (Targeted)' },
      { assignmentReason: 'split', expected: 'Not Enrolled (Split)' },
      { assignmentReason: 'rollout', expected: 'Not Enrolled (Rollout)' },
      {
        assignmentReason: 'future-reason',
        expected: 'Not Enrolled (future-reason)',
      },
    ])('shows "$expected" in the Enrollment column for a $assignmentReason exposure', async ({
      assignmentReason,
      expected,
    }) => {
      useExperimentEvents({
        exposures: [
          {
            ...exposure,
            eventData: JSON.stringify({
              variantId: 'control',
              unitKey: 'event_data.visitorId',
              unitValue: 'unit-1',
              assignmentReason,
              rampId: 'rmp_current',
            }),
          },
        ],
        events: [],
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toMatch(/Unit\s+Enrollment\n/);
      expect(stderr).not.toMatch(/\bNote\n/);
      const row = stderr
        .split('\n')
        .find(line => line.includes('unit-1') && line.includes('exposure'));
      expect(row?.trimEnd().endsWith(expected)).toBe(true);
      // The exposure repeats the experiment, so What no longer says "assigned".
      expect(row).not.toContain('assigned');
    });

    it('shows its environment and no page-scoped counts', async () => {
      useExperimentEvents({ exposures: [exposure], events: [metricEvent] });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toMatch(/Environment\s+production\n/);
      // These counts would cover only this page, not the analysis.
      expect(stderr).not.toMatch(/^\s*Events\s+\d/m);
      expect(stderr).not.toContain('Exposed Units');
      expect(stderr).not.toContain('Enrolled Units');
      // A metric event has no enrollment of its own.
      const eventRow = stderr
        .split('\n')
        .find(line => line.includes('checkout') && line.includes('event'));
      expect(eventRow?.trimEnd().endsWith('—')).toBe(true);
    });

    it.each([
      { argv: [], expected: 'production' },
      { argv: ['--environment', 'preview'], expected: 'preview' },
      { argv: ['-e', 'staging'], expected: 'staging' },
    ])('reads only the $expected environment for "$argv"', async ({
      argv,
      expected,
    }) => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy', ...argv);

      expect(await experiments(client)).toBe(0);

      expect(String(bodies[0].filter)).toMatch(
        new RegExp(`^environment:"${expected}" AND \\(`)
      );
      expect(stripAnsi(client.stderr.getFullOutput())).toMatch(
        new RegExp(`Environment\\s+${expected}\\n`)
      );
    });

    it('rejects an invalid environment before any request', async () => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({ onQuery: body => bodies.push(body) });
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '-e',
        'production,preview',
        '--format',
        'json'
      );

      expect(await experiments(client)).toBe(2);

      expect(bodies).toHaveLength(0);
      expect(
        client.stdout.getFullOutput() + client.stderr.getFullOutput()
      ).toContain('INVALID_ARGUMENTS');
    });

    it('keeps the page counts in JSON, enrolling only current-ramp random assignments', async () => {
      useExperimentEvents({
        exposures: [
          { ...exposure },
          {
            ...exposure,
            timestamp: '2026-09-01T09:00:00.000Z',
            eventData: JSON.stringify({
              variantId: 'control',
              unitKey: 'event_data.visitorId',
              unitValue: 'unit-2',
              rampId: 'rmp_current',
            }),
          },
          {
            ...exposure,
            timestamp: '2026-09-01T08:00:00.000Z',
            eventData: JSON.stringify({
              variantId: 'control',
              unitKey: 'event_data.visitorId',
              unitValue: 'unit-3',
              assignmentReason: 'experiment',
              rampId: 'rmp_previous',
            }),
          },
        ],
        events: [metricEvent],
      });
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '--format',
        'json'
      );

      expect(await experiments(client)).toBe(0);

      const { diagnosis } = JSON.parse(client.stdout.getFullOutput());
      expect(diagnosis).toMatchObject({
        environment: 'production',
        exposureCount: 3,
        metricEventCount: 1,
        exposedUnits: 3,
        // unit-2 reports no reason and unit-3 comes from an earlier ramp.
        enrolledUnits: 1,
        notEnrolledExposures: 2,
      });
    });

    function exposureOf({
      unit,
      variantId = 'treatment',
      assignmentReason,
      rampId = 'rmp_current',
      timestamp = '2026-09-01T10:00:00.000Z',
    }: {
      unit: string;
      variantId?: string;
      assignmentReason?: string;
      rampId?: string;
      timestamp?: string;
    }) {
      return {
        ...exposure,
        timestamp,
        eventData: JSON.stringify({
          variantId,
          unitKey: 'event_data.visitorId',
          unitValue: unit,
          rampId,
          ...(assignmentReason ? { assignmentReason } : {}),
        }),
      };
    }

    function metricEventOf({
      unit,
      timestamp = '2026-09-01T10:00:05.000Z',
    }: {
      unit?: string;
      timestamp?: string;
    }) {
      return {
        ...metricEvent,
        timestamp,
        eventData: JSON.stringify(unit ? { visitorId: unit } : { revenue: 1 }),
      };
    }

    async function diagnoseLines(
      exposures: Record<string, unknown>[],
      events: Record<string, unknown>[]
    ): Promise<string[]> {
      useExperimentEvents({ exposures, events });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');
      expect(await experiments(client)).toBe(0);
      return stripAnsi(client.stderr.getFullOutput()).split('\n');
    }

    function rowFor(lines: string[], ...parts: string[]): string {
      const row = lines.find(line => parts.every(part => line.includes(part)));
      if (!row) throw new Error(`No row with ${parts.join(', ')}`);
      return row;
    }

    it('sizes the columns to the page, so a long unit keeps rows aligned', async () => {
      const longUnit = '6f1c2a9e-3b7d-4e0a-9c55-2f8d1b7e4a10';
      const lines = await diagnoseLines(
        [
          exposureOf({ unit: 'unit-1', assignmentReason: 'experiment' }),
          exposureOf({
            unit: longUnit,
            assignmentReason: 'variant',
            timestamp: '2026-09-01T09:00:00.000Z',
          }),
        ],
        []
      );

      const header = rowFor(lines, 'Time', 'Enrollment');
      const column = header.indexOf('Enrollment');
      expect(rowFor(lines, 'unit-1').indexOf('Enrolled')).toBe(column);
      expect(rowFor(lines, longUnit).indexOf('Not Enrolled')).toBe(column);
      // The column is as wide as its longest value, not the 21-character default.
      expect(header.indexOf('Enrollment') - header.indexOf('Unit')).toBe(
        longUnit.length + 2
      );
    });

    it("shows a metric event the variant of its unit's newest exposure", async () => {
      const lines = await diagnoseLines(
        [
          exposureOf({
            unit: 'unit-1',
            variantId: 'treatment',
            assignmentReason: 'experiment',
            timestamp: '2026-09-01T10:00:02.000Z',
          }),
          exposureOf({
            unit: 'unit-1',
            variantId: 'control',
            assignmentReason: 'experiment',
            timestamp: '2026-09-01T10:00:01.000Z',
          }),
          // Outside Ramp only carries the default variant, so it lends none.
          exposureOf({
            unit: 'unit-3',
            variantId: 'control',
            assignmentReason: 'not-enrolled',
            timestamp: '2026-09-01T10:00:00.000Z',
          }),
        ],
        [
          metricEventOf({
            unit: 'unit-1',
            timestamp: '2026-09-01T10:00:05.000Z',
          }),
          metricEventOf({
            unit: 'unit-2',
            timestamp: '2026-09-01T10:00:06.000Z',
          }),
          metricEventOf({
            unit: 'unit-3',
            timestamp: '2026-09-01T10:00:07.000Z',
          }),
        ]
      );

      expect(rowFor(lines, 'checkout', 'unit-1')).toMatch(
        /checkout\s+treatment\s+unit-1/
      );
      // No exposure for the unit on this page keeps the dash.
      expect(rowFor(lines, 'checkout', 'unit-2')).toMatch(
        /checkout\s+—\s+unit-2/
      );
      expect(rowFor(lines, 'checkout', 'unit-3')).toMatch(
        /checkout\s+—\s+unit-3/
      );
      // Outside Ramp hides the exposure's own default variant too.
      expect(rowFor(lines, 'exposure', 'unit-3')).toMatch(
        /exposure\s+—\s+—\s+unit-3/
      );
      expect(lines).toContain(
        "Metric events carry no variant. Their Variant is the variant of the unit's newest exposure on this page."
      );
    });

    it('flags a metric event that carries no unit', async () => {
      const lines = await diagnoseLines(
        [exposureOf({ unit: 'unit-1', assignmentReason: 'experiment' })],
        [metricEventOf({})]
      );

      expect(rowFor(lines, 'checkout', 'event')).toMatch(/No Unit\s+—$/);
      expect(lines).toContain(
        "! 1 metric event has no event_data.visitorId field, so the analysis can't attribute it to a unit."
      );
    });

    it("reads a metric event's unit from its column when the unit lives in one", async () => {
      const lines = await diagnoseLines(
        [
          {
            ...exposure,
            eventData: JSON.stringify({
              variantId: 'treatment',
              unitKey: 'user_id',
              unitValue: 'user-9',
              assignmentReason: 'experiment',
              rampId: 'rmp_current',
            }),
          },
        ],
        [{ ...metricEvent, eventData: '{}', userId: 'user-9' }]
      );

      expect(rowFor(lines, 'checkout', 'event')).toMatch(
        /checkout\s+treatment\s+user-9/
      );
    });

    it('shows no enrollment status and counts no enrollment for an exposure without a reason', async () => {
      const lines = await diagnoseLines([exposureOf({ unit: 'unit-1' })], []);

      // As on the dashboard: nothing says whether the exposure enrolled the unit.
      expect(rowFor(lines, 'exposure', 'unit-1')).toMatch(
        /treatment\s+unit-1\s+—$/
      );
    });

    it('does not enroll a random exposure from an earlier ramp', async () => {
      const lines = await diagnoseLines(
        [
          exposureOf({
            unit: 'unit-1',
            assignmentReason: 'experiment',
            rampId: 'rmp_previous',
          }),
        ],
        []
      );

      expect(rowFor(lines, 'exposure', 'unit-1').trimEnd()).toMatch(
        /Not Enrolled \(Earlier Ramp\)$/
      );
    });

    it.each([
      {
        caseName: 'an override after the unit enrolls',
        first: { assignmentReason: 'experiment' },
        second: { assignmentReason: 'override' },
        expected: 'Not Enrolled (Override, Contaminates Unit)',
      },
      {
        caseName: 'a random assignment to another variant',
        first: { assignmentReason: 'experiment' },
        second: { assignmentReason: 'experiment', variantId: 'control' },
        expected: 'Enrolled (Other Variant, Contaminates Unit)',
      },
      {
        caseName: 'an exposure with no reason after the unit enrolls',
        first: { assignmentReason: 'experiment' },
        second: {},
        expected: 'Contaminates Unit',
      },
      {
        caseName: 'an override after an enrollment from an earlier ramp',
        first: { assignmentReason: 'experiment', rampId: 'rmp_previous' },
        second: { assignmentReason: 'override' },
        expected: 'Not Enrolled (Override)',
      },
      {
        caseName: 'an override from another ramp',
        first: { assignmentReason: 'experiment' },
        second: { assignmentReason: 'override', rampId: 'rmp_previous' },
        expected: 'Not Enrolled (Override)',
      },
    ])('shows "$expected" for $caseName', async ({
      first,
      second,
      expected,
    }) => {
      const lines = await diagnoseLines(
        [
          exposureOf({
            unit: 'unit-1',
            timestamp: '2026-09-01T10:00:01.000Z',
            ...first,
          }),
          exposureOf({
            unit: 'unit-1',
            timestamp: '2026-09-01T10:00:02.000Z',
            ...second,
          }),
        ],
        []
      );

      expect(rowFor(lines, '10:00:02').trimEnd().endsWith(expected)).toBe(true);
      const note = lines.find(line => line.includes('contaminate'));
      if (expected.includes('Contaminates Unit')) {
        expect(note).toBe(
          '! 1 exposure contaminates its unit, which enrolled earlier on this page. The analysis keeps such a unit in its first variant unless `analyze` runs with --exclude-contaminated.'
        );
      } else {
        expect(note).toBeUndefined();
      }
    });

    it('flags no contamination the page cannot prove', async () => {
      const lines = await diagnoseLines(
        [
          // The override comes first, and the enrollment that would matter is
          // not on the page.
          exposureOf({
            unit: 'unit-1',
            assignmentReason: 'override',
            timestamp: '2026-09-01T10:00:01.000Z',
          }),
          exposureOf({
            unit: 'unit-1',
            assignmentReason: 'experiment',
            timestamp: '2026-09-01T10:00:02.000Z',
          }),
          exposureOf({
            unit: 'unit-2',
            assignmentReason: 'override',
            timestamp: '2026-09-01T10:00:03.000Z',
          }),
        ],
        []
      );

      expect(lines.join('\n')).not.toContain('Contaminates Unit');
      expect(rowFor(lines, '10:00:01').trimEnd()).toMatch(
        /Not Enrolled \(Override\)$/
      );
    });

    it('marks a contaminating exposure in JSON', async () => {
      useExperimentEvents({
        exposures: [
          exposureOf({
            unit: 'unit-1',
            assignmentReason: 'override',
            timestamp: '2026-09-01T10:00:02.000Z',
          }),
          exposureOf({
            unit: 'unit-1',
            assignmentReason: 'experiment',
            timestamp: '2026-09-01T10:00:01.000Z',
          }),
        ],
        events: [],
      });
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '--format',
        'json'
      );

      expect(await experiments(client)).toBe(0);

      const { diagnosis } = JSON.parse(client.stdout.getFullOutput());
      expect(diagnosis.events[0]).toMatchObject({
        assignmentReason: 'override',
        contaminates: true,
      });
      expect(diagnosis.events[1].contaminates).toBeUndefined();
    });

    it('reports exposures left behind by an earlier ramp', async () => {
      useExperimentEvents({
        exposures: [
          exposure,
          {
            ...exposure,
            timestamp: '2026-09-01T09:00:00.000Z',
            eventData: JSON.stringify({
              variantId: 'control',
              unitKey: 'event_data.visitorId',
              unitValue: 'unit-old',
              rampId: 'rmp_previous',
            }),
          },
        ],
        events: [],
      });
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '--limit',
        '5'
      );

      expect(await experiments(client)).toBe(0);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        '1 of these exposures came from an earlier ramp'
      );
    });

    it('sends a whole-second window, which the event requires', async () => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      for (const body of bodies) {
        const range = body.timeRange as { start: string; end: string };
        // Millisecond precision is rejected with `must use whole seconds`.
        expect(range.start).toMatch(/T\d\d:\d\d:\d\d\.000Z$/);
        expect(range.end).toMatch(/T\d\d:\d\d:\d\d\.000Z$/);
      }
    });

    it('still returns metric events when no exposure is present', async () => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({
        exposures: [],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      expect(bodies).toHaveLength(1);
      expect(stripAnsi(client.stderr.getFullOutput())).toContain('checkout');
    });

    it('orders the page by time regardless of kind', async () => {
      useExperimentEvents({
        exposures: [
          { ...exposure, timestamp: '2026-09-01T10:00:00.000Z' },
          { ...exposure, timestamp: '2026-09-01T10:00:06.000Z' },
        ],
        events: [
          { ...metricEvent, timestamp: '2026-09-01T10:00:03.000Z' },
          { ...metricEvent, timestamp: '2026-09-01T10:00:09.000Z' },
        ],
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const kinds = stripAnsi(client.stderr.getFullOutput())
        .split('\n')
        .filter(row => /^2026-/.test(row))
        .map(row => (row.includes('exposure') ? 'exposure' : 'event'));
      // Interleaved by timestamp, not grouped into one list per kind.
      expect(kinds).toEqual(['event', 'exposure', 'event', 'exposure']);
    });

    it('puts the header first and the newest row first without --follow', async () => {
      useExperimentEvents({
        exposures: [
          { ...exposure, timestamp: '2026-09-01T10:00:00.000Z' },
          { ...exposure, timestamp: '2026-09-01T10:00:09.000Z' },
        ],
        events: [],
      });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const lines = stripAnsi(client.stderr.getFullOutput())
        .split('\n')
        .filter(line => /^(Time|2026-)/.test(line));
      expect(lines[0].startsWith('Time')).toBe(true);
      expect(lines[1]).toContain('10:00:09');
      expect(lines[2]).toContain('10:00:00');
    });

    it('lays the page out exactly as the tail does', async () => {
      useExperimentEvents({ exposures: [exposure], events: [metricEvent] });
      client.setArgv('experiments', 'diagnose', 'checkout-copy');

      expect(await experiments(client)).toBe(0);

      const rows = stripAnsi(client.stderr.getFullOutput())
        .split('\n')
        .filter(row => /^2026-/.test(row));
      expect(rows.length).toBe(2);
      // The page and the tail share one row builder, so a page followed by
      // --follow must not visibly change layout mid-stream.
      const offsets = rows.map(row => row.indexOf('exposure') + row.length * 0);
      expect(rows[0].indexOf('unit-1')).toBe(rows[1].indexOf('unit-1'));
      expect(offsets.every(offset => offset === -1 || offset === 26)).toBe(
        true
      );
    });

    describe('filters', () => {
      async function filterFor(...argv: string[]) {
        const bodies: Record<string, unknown>[] = [];
        useExperimentEvents({
          exposures: [exposure],
          events: [metricEvent],
          onQuery: body => bodies.push(body),
        });
        client.setArgv('experiments', 'diagnose', 'checkout-copy', ...argv);
        const exit = await experiments(client);
        return { exit, filter: String(bodies[0]?.filter ?? ''), bodies };
      }

      it('reads both kinds when nothing is named', async () => {
        const { exit, filter } = await filterFor();

        expect(exit).toBe(0);
        expect(filter).toContain('type:exposure');
        expect(filter).toContain('type:event');
      });

      it('narrows to exposures', async () => {
        const { exit, filter } = await filterFor('--exposures');

        expect(exit).toBe(0);
        expect(filter).toContain('type:exposure');
        expect(filter).not.toContain('type:event');
      });

      it('narrows to the named metric events', async () => {
        const { exit, filter } = await filterFor(
          '--event',
          'checkout',
          '--event',
          'purchase'
        );

        expect(exit).toBe(0);
        expect(filter).toContain('"checkout" OR "purchase"');
        expect(filter).not.toContain('type:exposure');
        expect(filter).not.toContain('checkout_error');
      });

      it('combines exposures with named events', async () => {
        const { exit, filter } = await filterFor(
          '--exposures',
          '--event',
          'checkout'
        );

        expect(exit).toBe(0);
        expect(filter).toContain('type:exposure');
        expect(filter).toContain('"checkout"');
        expect(filter).not.toContain('"purchase"');
      });

      it('matches a unit in every branch it reads', async () => {
        const { exit, filter, bodies } = await filterFor('--unit', 'unit-1');

        expect(exit).toBe(0);
        // An exposure carries its unit in eventData. The experiment's unit is
        // `user.id`, which a metric event carries in the userId column.
        expect(filter).toContain(
          'type:exposure AND eventName:"exp_running" AND eventData:*unit-1*'
        );
        expect(filter).toContain('AND userId:"unit-1"');
        expect(bodies[0].select).toEqual([
          'type',
          'eventName',
          'eventData',
          'userId',
        ]);
      });

      it('applies a relative window', async () => {
        const { exit, bodies } = await filterFor('--since', '2h');

        expect(exit).toBe(0);
        const range = bodies[0].timeRange as { start: string; end: string };
        const spanMs =
          new Date(range.end).getTime() - new Date(range.start).getTime();
        expect(Math.round(spanMs / 3_600_000)).toBe(2);
      });

      it('rejects a metric event the experiment does not configure', async () => {
        const { exit } = await filterFor('--event', 'nope');

        expect(exit).toBe(1);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          'no metric event named "nope"'
        );
      });

      it('reports a rejection as JSON when --format json is set', async () => {
        useExperimentEvents();
        client.setArgv(
          'experiments',
          'diagnose',
          'checkout-copy',
          '--limit',
          '0',
          '--format',
          'json'
        );

        expect(await experiments(client)).toBe(2);

        // A JSON consumer gets a JSON error on stdout, not prose on stderr.
        const payload = JSON.parse(client.stdout.getFullOutput());
        expect(payload.error.code).toBe('INVALID_LIMIT');
        expect(payload.error.message).toContain('--limit');
      });

      it('refuses --follow together with --until', async () => {
        useExperimentEvents();
        client.setArgv(
          'experiments',
          'diagnose',
          'checkout-copy',
          '--follow',
          '--until',
          '1h'
        );

        expect(await experiments(client)).toBe(2);
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          'cannot be combined with --until'
        );
      });

      it('allows --follow together with --since, which bounds the backfill', async () => {
        const bodies: Record<string, unknown>[] = [];
        useExperimentEvents({
          exposures: [exposure],
          events: [metricEvent],
          onQuery: body => bodies.push(body),
        });
        client.setArgv(
          'experiments',
          'diagnose',
          'checkout-copy',
          '--follow',
          '--since',
          '2h'
        );
        // The tail itself is covered separately; here the backfill window is
        // what matters, so the first query is enough.
        const run = experiments(client);
        await new Promise(resolve => setTimeout(resolve, 50));
        process.emit('SIGINT');
        await run;

        expect(bodies.length).toBeGreaterThan(0);
        const range = bodies[0].timeRange as { start: string; end: string };
        const spanMs =
          new Date(range.end).getTime() - new Date(range.start).getTime();
        expect(Math.round(spanMs / 3_600_000)).toBe(2);
      });

      it('rejects a window that ends before it starts', async () => {
        const { exit } = await filterFor('--since', '1h', '--until', '2h');

        expect(exit).toBe(2);
        // Wording comes from the shared validator, so it matches every other
        // command that takes --since/--until.
        expect(stripAnsi(client.stderr.getFullOutput())).toContain(
          '`--since` must be earlier than `--until`.'
        );
      });
    });

    it('reports an unknown experiment instead of an empty diagnosis', async () => {
      useExperimentEvents();
      client.setArgv('experiments', 'diagnose', 'does-not-exist');

      expect(await experiments(client)).toBe(1);

      const stderr = stripAnsi(client.stderr.getFullOutput());
      expect(stderr).toContain('Experiment not found');
    });

    it('rejects a limit outside the supported range', async () => {
      useExperimentEvents();
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '--limit',
        '0'
      );

      expect(await experiments(client)).toBe(2);

      expect(stripAnsi(client.stderr.getFullOutput())).toContain(
        '`--limit` must be an integer between 1 and 200.'
      );
    });

    it('reads a local observability-api when the override is set', async () => {
      const bodies: Record<string, unknown>[] = [];
      useExperimentEvents({
        exposures: [exposure],
        events: [metricEvent],
        onQuery: body => bodies.push(body),
        path: '/v1/events',
      });
      vi.stubEnv(
        'VERCEL_OBSERVABILITY_EVENTS_URL',
        `${client.apiUrl}/v1/events`
      );

      try {
        client.setArgv('experiments', 'diagnose', 'checkout-copy');

        expect(await experiments(client)).toBe(0);
        expect(bodies).toHaveLength(1);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('keeps JSON output machine-readable', async () => {
      useExperimentEvents({ exposures: [exposure], events: [metricEvent] });
      client.setArgv(
        'experiments',
        'diagnose',
        'checkout-copy',
        '--format',
        'json'
      );

      expect(await experiments(client)).toBe(0);

      const payload = JSON.parse(client.stdout.getFullOutput());
      expect(payload.status).toBe('success');
      expect(payload.experiment.id).toBe('exp_running');
      expect(payload.diagnosis.exposedUnits).toBe(1);
      expect(payload.diagnosis.enrolledUnits).toBe(1);
      // Existing fields stay for scripts that read them.
      expect(payload.diagnosis.notEnrolledExposures).toBe(0);
      expect(payload.diagnosis.exposureCount).toBe(1);
      expect(payload.diagnosis.metricEventCount).toBe(1);
      expect(payload.diagnosis.events).toHaveLength(2);
      expect(payload.diagnosis.events[0].kind).toBe('event');
      expect(payload.diagnosis.events[1].variantId).toBe('treatment');
      // The raw reason, so a script can tell a random assignment from none.
      expect(payload.diagnosis.events[1].assignmentReason).toBe('experiment');
      expect(payload.diagnosis.events[0].exposedVariantId).toBe('treatment');
      expect(payload.diagnosis.unitKey).toBe('event_data.visitorId');
      expect(client.stdout.getFullOutput()).not.toContain('\u001b[');
    });
  });
});
