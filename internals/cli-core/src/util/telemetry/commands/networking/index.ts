import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type {
  networkingCommand,
  privateLinkCommand,
} from '../../../../commands/networking/command';
import type { Operation } from '../../../../commands/networking/shared';

export class NetworkingTelemetryClient
  extends TelemetryClient
  implements
    TelemetryMethods<typeof networkingCommand>,
    TelemetryMethods<typeof privateLinkCommand>
{
  trackCliSubcommandPrivatelink(actual: string) {
    this.trackCliSubcommand({ subcommand: 'privatelink', value: actual });
  }

  trackCliSubcommandContext(actual: string) {
    this.trackCliSubcommand({ subcommand: 'context', value: actual });
  }

  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({ subcommand: 'list', value: actual });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({ subcommand: 'inspect', value: actual });
  }

  trackCliSubcommandCreate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'create', value: actual });
  }

  trackCliSubcommandUpdate(actual: string) {
    this.trackCliSubcommand({ subcommand: 'update', value: actual });
  }

  trackCliSubcommandDelete(actual: string) {
    this.trackCliSubcommand({ subcommand: 'delete', value: actual });
  }

  trackCliFlagJson(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('json');
    }
  }

  /**
   * Records the operation, whether its positional was given, and which
   * options it used. Every value is redacted: names, IDs, and AWS service
   * names can identify a customer.
   */
  trackOperation(
    operation: Operation,
    actual: string,
    positional: string | undefined,
    flags: object
  ) {
    this.trackCliSubcommandPrivatelink('privatelink');

    const subcommands: Record<Operation, (actual: string) => void> = {
      context: value => this.trackCliSubcommandContext(value),
      list: value => this.trackCliSubcommandList(value),
      inspect: value => this.trackCliSubcommandInspect(value),
      create: value => this.trackCliSubcommandCreate(value),
      update: value => this.trackCliSubcommandUpdate(value),
      delete: value => this.trackCliSubcommandDelete(value),
    };

    subcommands[operation](actual);

    if (
      positional !== undefined &&
      operation !== 'context' &&
      operation !== 'list'
    ) {
      this.trackCliArgument({
        arg: operation === 'create' ? 'name' : 'endpoint',
        value: this.redactedValue,
      });
    }

    for (const [flag, value] of Object.entries(flags)) {
      if (!flag.startsWith('--') || value === undefined) continue;
      const option = flag.slice(2);

      if (typeof value === 'boolean') {
        if (value) this.trackCliFlag(option);
        continue;
      }

      this.trackCliOption({ option, value: this.redactedValue });
    }
  }
}
