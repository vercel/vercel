import { beforeEach, describe, expect, it } from 'vitest';
import { TelemetryEventStore } from '../../../../../src/util/telemetry';
import {
  PageIntegrityTelemetryClient,
  type PageIntegrityResource,
} from '../../../../../src/util/telemetry/commands/page-integrity';
import { RootTelemetryClient } from '../../../../../src/util/telemetry/root';

describe('PageIntegrityTelemetryClient', () => {
  let telemetry: PageIntegrityTelemetryClient;
  let store: TelemetryEventStore;

  beforeEach(() => {
    store = new TelemetryEventStore({
      isDebug: true,
      config: { enabled: true },
    });
    telemetry = new PageIntegrityTelemetryClient({ opts: { store } });
  });

  it('records the root command', () => {
    const root = new RootTelemetryClient({ opts: { store } });
    root.trackCliCommandPageIntegrity('page-integrity');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'command:page-integrity', value: 'page-integrity' },
    ]);
  });

  it.each<PageIntegrityResource>([
    'scripts',
    'headers',
    'connections',
  ])('records the %s resource', resource => {
    telemetry.trackCliSubcommandResource(resource);

    expect(store.readonlyEvents).toMatchObject([
      { key: `subcommand:${resource}`, value: resource },
    ]);
  });

  it('provides command-specific resource trackers', () => {
    telemetry.trackCliSubcommandScripts('scripts');
    telemetry.trackCliSubcommandHeaders('headers');
    telemetry.trackCliSubcommandConnections('connections');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:scripts', value: 'scripts' },
      { key: 'subcommand:headers', value: 'headers' },
      { key: 'subcommand:connections', value: 'connections' },
    ]);
  });

  it('records singular resource aliases as typed', () => {
    telemetry.trackCliSubcommandScripts('script');
    telemetry.trackCliSubcommandHeaders('header');
    telemetry.trackCliSubcommandConnections('connection');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:scripts', value: 'script' },
      { key: 'subcommand:headers', value: 'header' },
      { key: 'subcommand:connections', value: 'connection' },
    ]);
  });

  it.each(['list', 'ls'])('records %s as the list subcommand', actual => {
    telemetry.trackCliSubcommandList(actual);

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:list', value: actual },
    ]);
  });

  it('redacts unknown subcommand values', () => {
    telemetry.trackCliSubcommandResource('scripts', 'private-script-url');
    telemetry.trackCliSubcommandList('private-input');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:scripts', value: '[REDACTED]' },
      { key: 'subcommand:list', value: '[REDACTED]' },
    ]);
  });

  it('records approve and reject, and redacts anything else typed in their place', () => {
    telemetry.trackCliSubcommandApprove('approve');
    telemetry.trackCliSubcommandApprove('private-input');
    telemetry.trackCliSubcommandReject('reject');
    telemetry.trackCliSubcommandReject('private-input');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:approve', value: 'approve' },
      { key: 'subcommand:approve', value: '[REDACTED]' },
      { key: 'subcommand:reject', value: 'reject' },
      { key: 'subcommand:reject', value: '[REDACTED]' },
    ]);
  });

  it('records that review options were used, never their values', () => {
    telemetry.trackCliOptionMessage('Stripe Elements on checkout');
    telemetry.trackCliOptionHash('sha256:9c6bbc2e');
    telemetry.trackCliFlagProduction(true);
    telemetry.trackCliFlagNoProduction(true);
    telemetry.trackCliOptionMessage(undefined);
    telemetry.trackCliFlagProduction(undefined);

    expect(store.readonlyEvents).toMatchObject([
      { key: 'option:message', value: '[REDACTED]' },
      { key: 'option:hash', value: '[REDACTED]' },
      { key: 'flag:production', value: 'TRUE' },
      { key: 'flag:no-production', value: 'TRUE' },
    ]);
    expect(store.readonlyEvents).toHaveLength(4);
  });

  it('records boolean flags without values', () => {
    telemetry.trackCliFlagAll(true);
    telemetry.trackCliFlagJson(true);

    expect(store.readonlyEvents).toMatchObject([
      { key: 'flag:all', value: 'TRUE' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('redacts project, limit, and continuation values', () => {
    telemetry.trackCliOptionProject('private-project');
    telemetry.trackCliOptionLimit(123);
    telemetry.trackCliOptionNext('private-cursor');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:limit', value: '[REDACTED]' },
      { key: 'option:next', value: '[REDACTED]' },
    ]);
  });

  it('records known statuses and redacts anything else', () => {
    telemetry.trackCliOptionStatus(['pending', 'auto-approved,rejected']);
    telemetry.trackCliOptionStatus(['pending', 'sk_live_secret']);
    telemetry.trackCliOptionStatus([',']);

    expect(store.readonlyEvents).toMatchObject([
      { key: 'option:status', value: 'pending,auto-approved,rejected' },
      { key: 'option:status', value: '[REDACTED]' },
      { key: 'option:status', value: '[REDACTED]' },
    ]);
  });

  it('does not record absent options or disabled flags', () => {
    telemetry.trackCliFlagAll(undefined);
    telemetry.trackCliFlagAll(false);
    telemetry.trackCliFlagJson(undefined);
    telemetry.trackCliFlagJson(false);
    telemetry.trackCliOptionProject(undefined);
    telemetry.trackCliOptionProject('');
    telemetry.trackCliOptionLimit(undefined);
    telemetry.trackCliOptionNext(undefined);
    telemetry.trackCliOptionNext('');
    telemetry.trackCliOptionStatus(undefined);
    telemetry.trackCliOptionStatus([]);

    expect(store.readonlyEvents).toEqual([]);
  });

  it('records inspect', () => {
    telemetry.trackCliSubcommandInspect('inspect');
    telemetry.trackCliSubcommandInspect('inspct');

    expect(store.readonlyEvents).toMatchObject([
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'subcommand:inspect', value: '[REDACTED]' },
    ]);
  });
});
