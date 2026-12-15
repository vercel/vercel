import { TelemetryClient } from '../..';
import type { flagsCommand } from '../../../../commands/flags/command';
import type { TelemetryMethods } from '../../types';

export class FlagsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof flagsCommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ls',
      value: actual,
    });
  }

  trackCliSubcommandCleanup(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'cleanup',
      value: actual,
    });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'inspect',
      value: actual,
    });
  }

  trackCliSubcommandVersions(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'versions',
      value: actual,
    });
  }

  trackCliSubcommandEvaluations(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'evaluations',
      value: actual,
    });
  }

  trackCliSubcommandStale(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'stale',
      value: actual,
    });
  }

  trackCliSubcommandOpen(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'open',
      value: actual,
    });
  }

  trackCliSubcommandCreate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'create',
      value: actual,
    });
  }

  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'update',
      value: actual,
    });
  }

  trackCliSubcommandSet(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'set',
      value: actual,
    });
  }

  trackCliSubcommandTargeting(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'targeting',
      value: actual,
    });
  }

  trackCliSubcommandUseTargeting(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'use-targeting',
      value: actual,
    });
  }

  trackCliSubcommandSplit(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'split',
      value: actual,
    });
  }

  trackCliSubcommandRollout(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rollout',
      value: actual,
    });
  }

  trackCliSubcommandDelete(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'delete',
      value: actual,
    });
  }

  trackCliSubcommandArchive(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'archive',
      value: actual,
    });
  }

  trackCliSubcommandUnarchive(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'unarchive',
      value: actual,
    });
  }

  trackCliSubcommandDisable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'disable',
      value: actual,
    });
  }

  trackCliSubcommandEnable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'enable',
      value: actual,
    });
  }

  trackCliSubcommandSdkKeys(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'sdk-keys',
      value: actual,
    });
  }

  trackCliSubcommandConnections(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'connections',
      value: actual,
    });
  }

  trackCliSubcommandSegments(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'segments',
      value: actual,
    });
  }

  trackCliSubcommandEntities(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'entities',
      value: actual,
    });
  }

  trackCliSubcommandLabels(actual: string) {
    this.trackCliSubcommand({ subcommand: 'labels', value: actual });
  }

  trackCliSubcommandRules(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules',
      value: actual,
    });
  }

  trackCliSubcommandTargets(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'targets',
      value: actual,
    });
  }

  trackCliSubcommandPrepare(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'prepare',
      value: actual,
    });
  }

  trackCliSubcommandDatafile(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'datafile',
      value: actual,
    });
  }

  trackCliSubcommandOverride(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'override',
      value: actual,
    });
  }
}
