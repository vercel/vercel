import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  templatesCommand,
  searchCommand,
  inspectCommand,
  deployCommand,
} from '../../../../commands/templates/command';
import { AGENT_REASON } from '../../../agent-output-constants';

export class TemplatesTelemetryClient
  extends TelemetryClient
  implements
    TelemetryMethods<typeof templatesCommand>,
    TelemetryMethods<typeof searchCommand>,
    TelemetryMethods<typeof inspectCommand>,
    TelemetryMethods<typeof deployCommand>
{
  private subcommand(name: 'search' | 'inspect' | 'deploy', actual: string) {
    this.trackCliSubcommand({
      subcommand: name,
      value: actual === name ? name : this.redactedValue,
    });
  }
  private option = (name: string) => (value?: string) =>
    this.trackRedactedCliOption(name, value);
  private flag = (name: string) => (value?: boolean) => {
    if (value) this.trackCliFlag(name);
  };

  trackCliSubcommandSearch(actual: string) {
    this.subcommand('search', actual);
  }
  trackCliSubcommandInspect(actual: string) {
    this.subcommand('inspect', actual);
  }
  trackCliSubcommandDeploy(actual: string) {
    this.subcommand('deploy', actual);
  }
  trackCliArgumentQuery(value?: string) {
    this.trackCliArgument({ arg: 'query', value: value && this.redactedValue });
  }
  trackCliArgumentSlugOrId(value?: string) {
    this.trackCliArgument({
      arg: 'slug-or-id',
      value: value && this.redactedValue,
    });
  }
  trackCliOptionFramework = this.option('framework');
  trackCliOptionType = this.option('type');
  trackCliOptionNext = this.option('next');
  trackCliOptionRepo = this.option('repo');
  trackCliOptionConfig = this.option('config');
  trackCliOptionResume = this.option('resume');
  trackCliFlagJson = this.flag('json');
  trackCliFlagYes = this.flag('yes');
  trackCliFlagPublic = this.flag('public');
  trackCliFlagProd = this.flag('prod');
  trackCliOptionLimit(value?: number) {
    this.trackRedactedCliOption(
      'limit',
      value === undefined ? undefined : String(value)
    );
  }

  trackOptions(flags: Record<string, unknown>) {
    for (const option of [
      'framework',
      'type',
      'next',
      'repo',
      'config',
      'resume',
    ] as const) {
      const value = flags[`--${option}`];
      if (typeof value === 'string') this.trackRedactedCliOption(option, value);
    }
    for (const flag of ['json', 'yes', 'public', 'prod'])
      if (flags[`--${flag}`]) this.trackCliFlag(flag);
    this.trackCliOptionLimit(
      typeof flags['--limit'] === 'number' ? flags['--limit'] : undefined
    );
    this.trackCliOptionFormat(
      typeof flags['--format'] === 'string' ? flags['--format'] : undefined
    );
  }
  trackOutcome(reason: string) {
    if (
      reason === 'success' ||
      reason === 'canceled' ||
      Object.values(AGENT_REASON).some(value => value === reason)
    )
      this.trackCommandOutput({ key: 'outcome', value: reason });
  }
  trackStage(stage: string) {
    if (
      [
        'repository',
        'connector-setup',
        'source',
        'projects',
        'resources',
        'connectors',
        'microfrontends',
        'deployments',
      ].includes(stage)
    )
      this.trackCommandOutput({ key: 'stage', value: stage });
  }
}
