import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type * as commands from '../../../../commands/billing/command';

type Methods<K extends Exclude<keyof typeof commands, 'INVOICE_STATUSES'>> =
  TelemetryMethods<(typeof commands)[K]>;

export class BillingTelemetryClient
  extends TelemetryClient
  implements
    Methods<'billingCommand'>,
    Methods<'overviewSubcommand'>,
    Methods<'invoicesSubcommand'>,
    Methods<'invoicesListSubcommand'>,
    Methods<'invoicesInspectSubcommand'>,
    Methods<'invoicesUpcomingSubcommand'>,
    Methods<'invoicesDownloadSubcommand'>
{
  private sub = (subcommand: string) => (value: string) =>
    this.trackSubcommand(subcommand, value);
  private option = (option: string) => (value?: string) =>
    this.trackRedactedCliOption(option, value);
  private flag = (flag: string) => (value?: boolean) => {
    if (value) this.trackCliFlag(flag);
  };

  trackCliSubcommandOverview = this.sub('overview');
  trackCliSubcommandUsage = this.sub('usage');
  trackCliSubcommandBudgets = this.sub('budgets');
  trackCliSubcommandInvoices = this.sub('invoices');
  trackCliSubcommandList = this.sub('list');
  trackCliSubcommandInspect = this.sub('inspect');
  trackCliSubcommandUpcoming = this.sub('upcoming');
  trackCliSubcommandDownload = this.sub('download');
  trackCliOptionNext = this.option('next');
  trackCliOptionOutput = this.option('output');
  trackCliFlagJson = this.flag('json');
  trackCliFlagAll = this.flag('all');

  trackSubcommand(subcommand: string, value: string) {
    this.trackCliSubcommand({ subcommand, value });
  }

  trackCliArgumentInvoice(value: string | undefined) {
    this.trackCliArgument({
      arg: 'invoice',
      value: value && this.redactedValue,
    });
  }

  trackCliOptionStatus(value: string[] | undefined) {
    this.trackRedactedCliOption('status', value?.join(','));
  }

  trackCliOptionLimit(value: number | undefined) {
    if (value === undefined) return;
    this.trackCliOption({ option: 'limit', value: String(value) });
  }

  /** Tracks every option a billing subcommand accepts. */
  trackOptions(flags: {
    '--status'?: string[];
    '--limit'?: number;
    '--next'?: string;
    '--output'?: string;
    '--json'?: boolean;
    '--all'?: boolean;
  }) {
    this.trackCliOptionStatus(flags['--status']);
    this.trackCliOptionLimit(flags['--limit']);
    this.trackCliOptionNext(flags['--next']);
    this.trackCliOptionOutput(flags['--output']);
    this.trackCliFlagJson(flags['--json']);
    this.trackCliFlagAll(flags['--all']);
  }
}
