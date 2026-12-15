import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type { redirectsCommand } from '../../../../commands/redirects/command';

export class RedirectsTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof redirectsCommand>
{
  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'list',
      value: actual,
    });
  }

  trackCliSubcommandListVersions(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'list-versions',
      value: actual,
    });
  }

  trackCliSubcommandAdd(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'add',
      value: actual,
    });
  }

  trackCliSubcommandUpload(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'upload',
      value: actual,
    });
  }

  trackCliSubcommandImport(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'import',
      value: actual,
    });
  }

  trackCliOptionConfirmName(name: string | undefined) {
    this.trackRedactedCliOption('confirm-name', name);
  }

  trackCliOptionEffectsDigest(digest: string | undefined) {
    this.trackRedactedCliOption('effects-digest', digest);
  }

  trackCliFlagYes(yes: boolean | undefined) {
    if (yes) {
      this.trackCliFlag('yes');
    }
  }

  trackCliSubcommandRemove(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'remove',
      value: actual,
    });
  }

  trackCliSubcommandPromote(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'promote',
      value: actual,
    });
  }

  trackCliSubcommandRestore(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'restore',
      value: actual,
    });
  }
}
