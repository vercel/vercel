import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import {
  listStatuses,
  type pageIntegrityCommand,
} from '../../../../commands/page-integrity/command';
import { normalizeRepeatableStringFilters } from '../../../command-validation';

// Every status any list accepts. Scripts accept them all.
const knownStatuses: readonly string[] = listStatuses.scripts;

export type PageIntegrityResource = 'scripts' | 'headers' | 'connections';

const singular: Record<PageIntegrityResource, string> = {
  scripts: 'script',
  headers: 'header',
  connections: 'connection',
};

export class PageIntegrityTelemetryClient
  extends TelemetryClient
  implements TelemetryMethods<typeof pageIntegrityCommand>
{
  trackCliSubcommandResource(
    resource: PageIntegrityResource,
    actual: string = resource
  ) {
    this.trackCliSubcommand({
      subcommand: resource,
      value:
        actual === resource || actual === singular[resource]
          ? actual
          : this.redactedValue,
    });
  }

  trackCliSubcommandEnable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'enable',
      value: actual === 'enable' ? actual : this.redactedValue,
    });
  }

  trackCliSubcommandDisable(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'disable',
      value: actual === 'disable' ? actual : this.redactedValue,
    });
  }

  trackCliOptionPath(value: string[] | undefined) {
    this.trackRedactedCliOption('path', value?.join(','));
  }

  trackCliOptionExact(value: string[] | undefined) {
    this.trackRedactedCliOption('exact', value?.join(','));
  }

  trackCliOptionRegex(value: string[] | undefined) {
    this.trackRedactedCliOption('regex', value?.join(','));
  }

  trackCliFlagYes(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('yes');
    }
  }

  /** `actual` is `default` when the user ran `vercel page-integrity` alone. */
  trackCliSubcommandStatus(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'status',
      value:
        actual === 'status' || actual === 'default'
          ? actual
          : this.redactedValue,
    });
  }

  trackCliSubcommandScripts(actual: string) {
    this.trackCliSubcommandResource('scripts', actual);
  }

  trackCliSubcommandHeaders(actual: string) {
    this.trackCliSubcommandResource('headers', actual);
  }

  trackCliSubcommandConnections(actual: string) {
    this.trackCliSubcommandResource('connections', actual);
  }

  trackCliSubcommandList(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'list',
      value: actual === 'list' || actual === 'ls' ? actual : this.redactedValue,
    });
  }

  trackCliSubcommandInspect(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'inspect',
      value: actual === 'inspect' ? actual : this.redactedValue,
    });
  }

  trackCliSubcommandApprove(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'approve',
      value: actual === 'approve' ? actual : this.redactedValue,
    });
  }

  trackCliSubcommandReject(actual: string) {
    this.trackCliSubcommand({
      subcommand: 'reject',
      value: actual === 'reject' ? actual : this.redactedValue,
    });
  }

  /** The justification is the user's own text, so only its presence is recorded. */
  trackCliOptionMessage(value: string | undefined) {
    this.trackRedactedCliOption('message', value);
  }

  trackCliOptionHash(value: string | undefined) {
    this.trackRedactedCliOption('hash', value);
  }

  trackCliFlagProduction(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('production');
    }
  }

  trackCliFlagNoProduction(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('no-production');
    }
  }

  trackCliFlagAll(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('all');
    }
  }

  trackCliOptionProject(value: string | undefined) {
    this.trackRedactedCliOption('project', value);
  }

  trackCliFlagJson(value: boolean | undefined) {
    if (value) {
      this.trackCliFlag('json');
    }
  }

  trackCliOptionLimit(value: number | undefined) {
    if (typeof value === 'number') {
      this.trackCliOption({
        option: 'limit',
        value: this.redactedValue,
      });
    }
  }

  trackCliOptionNext(value: string | undefined) {
    this.trackRedactedCliOption('next', value);
  }

  /**
   * Records the statuses when they're all known values. This runs before
   * validation, so anything else could be text pasted into the wrong flag.
   */
  trackCliOptionStatus(value: string[] | undefined) {
    if (!value?.length) return;
    const statuses = normalizeRepeatableStringFilters(value);
    const isKnown =
      statuses.length > 0 && statuses.every(s => knownStatuses.includes(s));
    this.trackCliOption({
      option: 'status',
      value: isKnown ? statuses.join(',') : this.redactedValue,
    });
  }
}
