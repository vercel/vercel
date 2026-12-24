import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { firewallCommand } from '../../../../commands/firewall/command';
import type { AiBotsCategory } from '../../../firewall/ai-bots';

export class FirewallTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof firewallCommand>
{
  trackCliOptionCategory(
    value: string | undefined,
    categories: readonly AiBotsCategory[]
  ) {
    if (value !== undefined) {
      this.trackCliOption({
        option: 'category',
        value: categories.some(category => category.id === value)
          ? value
          : this.redactedValue,
      });
    }
  }

  trackCliOptionConfirmName(value: string | undefined) {
    this.trackRedactedCliOption('confirm-name', value);
  }

  trackCliFlagYes(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('yes');
    }
  }

  trackCliFlagTeamLevel(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('team-level');
    }
  }

  trackCliSubcommandStatus(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'status',
      value: actual,
    });
  }

  trackCliSubcommandOverview(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'overview',
      value: actual,
    });
  }

  trackCliSubcommandDiff(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'diff',
      value: actual,
    });
  }

  trackCliSubcommandPublish(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'publish',
      value: actual,
    });
  }

  trackCliSubcommandDiscard(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'discard',
      value: actual,
    });
  }

  trackCliSubcommandRules(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules',
      value: actual,
    });
  }

  trackCliSubcommandRulesList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:list',
      value: actual,
    });
  }

  trackCliSubcommandRulesInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:inspect',
      value: actual,
    });
  }

  trackCliSubcommandRulesAdd(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:add',
      value: actual,
    });
  }

  trackCliSubcommandRulesUpdate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:update',
      value: actual,
    });
  }

  trackCliSubcommandRulesEnable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:enable',
      value: actual,
    });
  }

  trackCliSubcommandRulesDisable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:disable',
      value: actual,
    });
  }

  trackCliSubcommandRulesRemove(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:remove',
      value: actual,
    });
  }

  trackCliSubcommandRulesReorder(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:reorder',
      value: actual,
    });
  }

  trackCliSubcommandRulesMove(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'rules:move',
      value: actual,
    });
  }

  trackCliSubcommandIpBlocks(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ip-blocks',
      value: actual,
    });
  }

  trackCliSubcommandIpBlocksList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ip-blocks:list',
      value: actual,
    });
  }

  trackCliSubcommandIpBlocksBlock(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ip-blocks:block',
      value: actual,
    });
  }

  trackCliSubcommandIpBlocksUnblock(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'ip-blocks:unblock',
      value: actual,
    });
  }

  trackCliSubcommandSystemBypass(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-bypass',
      value: actual,
    });
  }

  trackCliSubcommandSystemBypassList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-bypass:list',
      value: actual,
    });
  }

  trackCliSubcommandSystemBypassAdd(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-bypass:add',
      value: actual,
    });
  }

  trackCliSubcommandSystemBypassRemove(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-bypass:remove',
      value: actual,
    });
  }

  trackCliSubcommandAttackMode(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'attack-mode',
      value: actual,
    });
  }

  trackCliSubcommandAttackModeEnable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'attack-mode:enable',
      value: actual,
    });
  }

  trackCliSubcommandAttackModeDisable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'attack-mode:disable',
      value: actual,
    });
  }

  trackCliSubcommandSystemMitigations(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-mitigations',
      value: actual,
    });
  }

  trackCliSubcommandSystemMitigationsPause(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-mitigations:pause',
      value: actual,
    });
  }

  trackCliSubcommandSystemMitigationsResume(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'system-mitigations:resume',
      value: actual,
    });
  }

  trackCliSubcommandAlerts(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'alerts',
      value: actual,
    });
  }

  trackCliSubcommandAlertsList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'alerts:list',
      value: actual,
    });
  }

  trackCliSubcommandAlertsInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'alerts:inspect',
      value: actual,
    });
  }

  trackCliSubcommandPersistentActions(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'persistent-actions',
      value: actual,
    });
  }

  trackCliSubcommandPersistentActionsList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'persistent-actions:list',
      value: actual,
    });
  }

  trackCliSubcommandPersistentActionsInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'persistent-actions:inspect',
      value: actual,
    });
  }

  trackCliSubcommandTraffic(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'traffic',
      value: actual,
    });
  }

  trackCliSubcommandTrafficList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'traffic:list',
      value: actual,
    });
  }

  trackCliSubcommandTrafficInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'traffic:inspect',
      value: actual,
    });
  }

  trackCliSubcommandBotManagement(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'bot-management',
      value: actual,
    });
  }

  trackCliSubcommandManagedRulesets(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'managed-rulesets',
      value: actual,
    });
  }

  trackCliSubcommandManagedRulesetsList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'managed-rulesets:list',
      value: actual,
    });
  }

  trackCliSubcommandManagedRulesetsEnable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'managed-rulesets:enable',
      value: actual,
    });
  }

  trackCliSubcommandManagedRulesetsDisable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'managed-rulesets:disable',
      value: actual,
    });
  }

  trackCliSubcommandManagedRulesetsUpdate(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'managed-rulesets:update',
      value: actual,
    });
  }
}
