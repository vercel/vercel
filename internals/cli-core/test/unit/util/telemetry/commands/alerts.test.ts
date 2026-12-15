import { beforeEach, describe, expect, it } from 'vitest';
import { TelemetryEventStore } from '../../../../../src/util/telemetry';
import { AlertsTelemetryClient } from '../../../../../src/util/telemetry/commands/alerts';

describe('AlertsTelemetryClient', () => {
  let telemetry: AlertsTelemetryClient;
  let telemetryEventStore: TelemetryEventStore;

  beforeEach(() => {
    telemetryEventStore = new TelemetryEventStore({
      isDebug: true,
      config: {
        enabled: true,
      },
    });
    telemetry = new AlertsTelemetryClient({
      opts: {
        store: telemetryEventStore,
      },
    });
  });

  it('redacts approval names and effects digests', () => {
    telemetry.trackCliOptionConfirmName('grp_private');
    telemetry.trackCliOptionEffectsDigest('private-digest');

    expect(telemetryEventStore.readonlyEvents).toMatchObject([
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'option:effects-digest', value: '[REDACTED]' },
    ]);
  });

  describe('trackCliOptionType', () => {
    it('records known alert types verbatim', () => {
      telemetry.trackCliOptionType([
        'usage_anomaly',
        'botId_anomaly',
        'custom_alert',
      ]);

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        {
          key: 'option:type',
          value: 'usage_anomaly,botId_anomaly,custom_alert',
        },
      ]);
    });

    it('redacts values that are not known alert types', () => {
      telemetry.trackCliOptionType([
        'error_anomaly',
        'vcp_secrettoken123',
        'not_a_real_type',
      ]);

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        {
          key: 'option:type',
          value: 'error_anomaly,[REDACTED],[REDACTED]',
        },
      ]);
    });

    it('records nothing when no types are given', () => {
      telemetry.trackCliOptionType([]);
      telemetry.trackCliOptionType(undefined);

      expect(telemetryEventStore.readonlyEvents).toEqual([]);
    });
  });

  describe('trackCliOptionDuration', () => {
    it.each([
      ['8h', '8h'],
      [' 7D ', '7d'],
      ['forever', 'forever'],
    ])('records the accepted duration %j', (input, expected) => {
      telemetry.trackCliOptionDuration(input);

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        { key: 'option:duration', value: expected },
      ]);
    });

    it.each([
      'abcd1234secret',
      '30s',
      '2y',
    ])('redacts the rejected duration %j', input => {
      telemetry.trackCliOptionDuration(input);

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        { key: 'option:duration', value: '[REDACTED]' },
      ]);
    });
  });

  describe('trackCliOptionView', () => {
    it('records a known view', () => {
      telemetry.trackCliOptionView('muted');

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        { key: 'option:view', value: 'muted' },
      ]);
    });

    it('redacts an unknown view', () => {
      telemetry.trackCliOptionView('vcp_secret');

      expect(telemetryEventStore.readonlyEvents).toMatchObject([
        { key: 'option:view', value: '[REDACTED]' },
      ]);
    });
  });
});
