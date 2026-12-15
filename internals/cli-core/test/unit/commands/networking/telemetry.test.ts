import { describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { endpoint, noEndpoints, project, run } from './fixtures';

describe('PrivateLink telemetry', () => {
  it('tracks create inputs without recording their values', async () => {
    project();
    noEndpoints();
    client.scenario.post('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.status(201).json({
        ...endpoint,
        privateDnsNames: ['payments.internal'],
      })
    );

    expect(
      await run(
        'create',
        'confidential-name',
        '--project',
        'confidential-project',
        '--region',
        'iad1',
        '--aws-service-name',
        'confidential-service',
        '--private-dns',
        '--timeout',
        '1s',
        '--json'
      )
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:create', value: 'create' },
      { key: 'argument:name', value: '[REDACTED]' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:region', value: '[REDACTED]' },
      { key: 'option:aws-service-name', value: '[REDACTED]' },
      { key: 'flag:private-dns', value: 'TRUE' },
      { key: 'option:timeout', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
    expect(
      JSON.stringify(client.telemetryEventStore.readonlyEvents)
    ).not.toContain('confidential');
  });

  it('omits the name argument when create requires it noninteractively', async () => {
    expect(
      await run(
        'create',
        '--project',
        'confidential-project',
        '--region',
        'iad1',
        '--aws-service-name',
        'confidential-service',
        '--json'
      )
    ).toBe(2);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:create', value: 'create' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:region', value: '[REDACTED]' },
      { key: 'option:aws-service-name', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
  });

  it('tracks update and explicit DNS disabling with redacted selectors and name', async () => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({ ...endpoint, privateDnsNames: ['payments.internal'] })
    );
    client.scenario.patch(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => res.json({ ...endpoint, name: 'confidential-name' })
    );

    expect(
      await run(
        'update',
        'ple_example',
        '--network',
        'opaque-id',
        '--name',
        'confidential-name',
        '--no-private-dns',
        '--confirm-name',
        'ple_example',
        '--json'
      )
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:endpoint', value: '[REDACTED]' },
      { key: 'option:network', value: '[REDACTED]' },
      { key: 'option:name', value: '[REDACTED]' },
      { key: 'flag:no-private-dns', value: 'TRUE' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('tracks inspect with --wait and omits absent options', async () => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );

    expect(
      await run('inspect', 'ple_example', '--network', 'opaque-id', '--wait')
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:inspect', value: 'inspect' },
      { key: 'argument:endpoint', value: '[REDACTED]' },
      { key: 'option:network', value: '[REDACTED]' },
      { key: 'flag:wait', value: 'TRUE' },
    ]);
  });

  it.each([
    'delete',
    'rm',
    'del',
  ])('tracks %s under canonical delete without recording endpoint IDs', async action => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.delete(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) => res.status(204).end()
    );

    expect(
      await run(
        action,
        'ple_example',
        '--network',
        'opaque-id',
        '--confirm-name',
        'ple_example',
        '--no-wait',
        '--json'
      )
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:delete', value: action },
      { key: 'argument:endpoint', value: '[REDACTED]' },
      { key: 'option:network', value: '[REDACTED]' },
      { key: 'option:confirm-name', value: '[REDACTED]' },
      { key: 'flag:no-wait', value: 'TRUE' },
      { key: 'flag:json', value: 'TRUE' },
      { key: 'approval', value: 'destructive:approved' },
    ]);
  });

  it('tracks context without inventing arguments or absent flags', async () => {
    project();
    client.scenario.get('/v1/connect/networks/opaque-id', (_req, res) =>
      res.json({ id: 'opaque-id', name: 'payments' })
    );

    expect(await run('context', '--network', 'opaque-id')).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:context', value: 'context' },
      { key: 'option:network', value: '[REDACTED]' },
    ]);
  });

  it('redacts a returned pagination cursor and tracks canonical list', async () => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([
        endpoint,
        { ...endpoint, endpointId: 'ple_older', createdAt: 50 },
      ])
    );

    expect(
      await run('list', '--project', 'example', '--limit', '1', '--json')
    ).toBe(0);

    const cursor = JSON.parse(client.stdout.getFullOutput()).pagination.next;

    expect(cursor).toEqual(expect.any(String));
    client.telemetryEventStore.reset();

    expect(
      await run('list', '--project', 'example', '--next', cursor, '--json')
    ).toBe(0);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:privatelink', value: 'privatelink' },
      { key: 'subcommand:list', value: 'list' },
      { key: 'option:project', value: '[REDACTED]' },
      { key: 'option:next', value: '[REDACTED]' },
      { key: 'flag:json', value: 'TRUE' },
    ]);
    expect(
      JSON.stringify(client.telemetryEventStore.readonlyEvents)
    ).not.toContain(cursor);
  });
});
