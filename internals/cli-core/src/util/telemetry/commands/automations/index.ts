import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type * as commands from '../../../../commands/automations/command';

type Methods<K extends keyof typeof commands> = TelemetryMethods<
  (typeof commands)[K]
>;

/** Telemetry for every automations command. User content is redacted. */
export class AutomationsTelemetryClient
  extends TelemetryClient
  implements
    Methods<'automationsCommand'>,
    Methods<'listSubcommand'>,
    Methods<'inspectSubcommand'>,
    Methods<'createSubcommand'>,
    Methods<'updateSubcommand'>,
    Methods<'enableSubcommand'>,
    Methods<'disableSubcommand'>,
    Methods<'approveSubcommand'>,
    Methods<'revokeSubcommand'>,
    Methods<'deleteSubcommand'>,
    Methods<'runSubcommand'>,
    Methods<'validateSubcommand'>,
    Methods<'runsSubcommand'>,
    Methods<'runsListSubcommand'>,
    Methods<'runsInspectSubcommand'>,
    Methods<'runsCancelSubcommand'>,
    Methods<'plansSubcommand'>,
    Methods<'plansListSubcommand'>,
    Methods<'plansInspectSubcommand'>,
    Methods<'plansApproveSubcommand'>,
    Methods<'plansRejectSubcommand'>,
    Methods<'plansRevokeSubcommand'>,
    Methods<'plansRunSubcommand'>
{
  private sub = (subcommand: string) => (value: string) =>
    this.trackSubcommand(subcommand, value);
  private arg = (arg: string) => (value?: string) =>
    this.trackCliArgument({ arg, value: value && this.redactedValue });
  private option = (option: string) => (value?: string) =>
    this.trackRedactedCliOption(option, value);
  private flag = (flag: string) => (value?: boolean) => {
    if (value) this.trackCliFlag(flag);
  };

  trackSubcommand(subcommand: string, value: string) {
    this.trackCliSubcommand({ subcommand, value });
  }

  trackCliSubcommandList = this.sub('list');
  trackCliSubcommandInspect = this.sub('inspect');
  trackCliSubcommandCreate = this.sub('create');
  trackCliSubcommandUpdate = this.sub('update');
  trackCliSubcommandEnable = this.sub('enable');
  trackCliSubcommandDisable = this.sub('disable');
  trackCliSubcommandApprove = this.sub('approve');
  trackCliSubcommandRevoke = this.sub('revoke');
  trackCliSubcommandDelete = this.sub('delete');
  trackCliSubcommandRun = this.sub('run');
  trackCliSubcommandValidate = this.sub('validate');
  trackCliSubcommandRuns = this.sub('runs');
  trackCliSubcommandCancel = this.sub('cancel');
  trackCliSubcommandPlans = this.sub('plans');
  trackCliSubcommandReject = this.sub('reject');

  trackCliArgumentAutomation = this.arg('automation');
  trackCliArgumentRun = this.arg('run');
  trackCliArgumentPlan = this.arg('plan');
  trackCliArgumentFile = this.arg('file');

  trackCliOptionStatus = this.option('status');
  trackCliOptionApproval = this.option('approval');
  trackCliOptionNext = this.option('next');
  trackCliOptionScript = this.option('script');
  trackCliOptionConfig = this.option('config');
  trackCliOptionConfirmName = this.option('confirm-name');
  trackCliOptionEffectsDigest = this.option('effects-digest');
  trackCliOptionInput = this.option('input');
  trackCliOptionTimeout = this.option('timeout');
  trackCliOptionAutomation = this.option('automation');
  trackCliOptionTrigger = this.option('trigger');
  trackCliOptionSince = this.option('since');
  trackCliOptionUntil = this.option('until');
  trackCliOptionStep = this.option('step');
  trackCliOptionRun = this.option('run');
  trackCliOptionMessage = this.option('message');

  trackCliFlagJson = this.flag('json');
  trackCliFlagIncludeScript = this.flag('include-script');
  trackCliFlagNoEnable = this.flag('no-enable');
  trackCliFlagYes = this.flag('yes');
  trackCliFlagFollow = this.flag('follow');
  trackCliFlagNoRun = this.flag('no-run');

  trackCliOptionLimit(value: number | undefined) {
    if (value === undefined) return;
    this.trackCliOption({ option: 'limit', value: String(value) });
  }

  trackCliOptionSet(values: string[] | undefined) {
    if (values && values.length > 0) {
      this.trackCliOption({ option: 'set', value: String(values.length) });
    }
  }

  trackOptions(flags: Record<string, unknown>) {
    if (typeof flags['--status'] === 'string') {
      this.trackCliOptionStatus(flags['--status']);
    }
    if (typeof flags['--approval'] === 'string') {
      this.trackCliOptionApproval(flags['--approval']);
    }
    if (typeof flags['--limit'] === 'number') {
      this.trackCliOptionLimit(flags['--limit']);
    }
    if (typeof flags['--next'] === 'string') {
      this.trackCliOptionNext(flags['--next']);
    }
    if (typeof flags['--script'] === 'string') {
      this.trackCliOptionScript(flags['--script']);
    }
    if (typeof flags['--include-script'] === 'boolean') {
      this.trackCliFlagIncludeScript(flags['--include-script']);
    }
    if (typeof flags['--config'] === 'string') {
      this.trackCliOptionConfig(flags['--config']);
    }
    if (Array.isArray(flags['--set'])) {
      this.trackCliOptionSet(flags['--set'] as string[]);
    }
    if (typeof flags['--confirm-name'] === 'string') {
      this.trackCliOptionConfirmName(flags['--confirm-name']);
    }
    if (typeof flags['--effects-digest'] === 'string') {
      this.trackCliOptionEffectsDigest(flags['--effects-digest']);
    }
    if (typeof flags['--input'] === 'string') {
      this.trackCliOptionInput(flags['--input']);
    }
    if (typeof flags['--timeout'] === 'string') {
      this.trackCliOptionTimeout(flags['--timeout']);
    }
    if (typeof flags['--automation'] === 'string') {
      this.trackCliOptionAutomation(flags['--automation']);
    }
    if (typeof flags['--trigger'] === 'string') {
      this.trackCliOptionTrigger(flags['--trigger']);
    }
    if (typeof flags['--since'] === 'string') {
      this.trackCliOptionSince(flags['--since']);
    }
    if (typeof flags['--until'] === 'string') {
      this.trackCliOptionUntil(flags['--until']);
    }
    if (typeof flags['--step'] === 'string') {
      this.trackCliOptionStep(flags['--step']);
    }
    if (typeof flags['--run'] === 'string') {
      this.trackCliOptionRun(flags['--run']);
    }
    if (typeof flags['--message'] === 'string') {
      this.trackCliOptionMessage(flags['--message']);
    }
    if (typeof flags['--no-enable'] === 'boolean') {
      this.trackCliFlagNoEnable(flags['--no-enable']);
    }
    if (typeof flags['--yes'] === 'boolean') {
      this.trackCliFlagYes(flags['--yes']);
    }
    if (typeof flags['--follow'] === 'boolean') {
      this.trackCliFlagFollow(flags['--follow']);
    }
    if (typeof flags['--no-run'] === 'boolean') {
      this.trackCliFlagNoRun(flags['--no-run']);
    }
    if (typeof flags['--json'] === 'boolean') {
      this.trackCliFlagJson(flags['--json']);
    }
  }
}
