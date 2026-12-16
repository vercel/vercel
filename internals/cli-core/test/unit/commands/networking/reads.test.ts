import { afterEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import { endpoint, project, run } from './fixtures';

afterEach(() => vi.restoreAllMocks());

describe('PrivateLink context and presentation pages', () => {
  it('discovers the selected project accounts before any endpoint exists, matching its configuration links', async () => {
    project({
      staticIps: { enabled: true },
      connectConfigurations: [
        { connectConfigurationId: 'cfg_selected', dc: 'iad1' },
        { connectConfigurationId: 'cfg_unknown', dc: 'fra1' },
      ],
    });
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.json([
        {
          Id: 'unused',
          AWS: { AccountId: 'wrong', Region: 'us-west-2' },
          dc: 'sfo1',
          teamPrincipalRoleArn: 'wrong',
        },
        {
          Id: 'cfg_selected',
          AWS: { AccountId: '123456789012', Region: 'us-east-1' },
          dc: 'iad1',
          SharedTemplateType: 'v2',
          teamPrincipalRoleArn: 'arn:aws:iam::123456789012:role/team-example',
        },
      ])
    );
    expect(await run('context', '--project', 'selected', '--json')).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.context).toMatchObject({
      teamId: 'team_example',
      projectId: 'prj_example',
      staticIpsEnabled: true,
      regions: [
        {
          configurationId: 'cfg_selected',
          vercelRegion: 'iad1',
          awsAccountId: '123456789012',
          awsRegion: 'us-east-1',
          teamPrincipalRoleArn: 'arn:aws:iam::123456789012:role/team-example',
          sharedTemplateType: 'v2',
          compatible: true,
          compatibilityReason: null,
        },
        {
          configurationId: 'cfg_unknown',
          vercelRegion: 'fra1',
          awsAccountId: null,
          awsRegion: null,
          teamPrincipalRoleArn: null,
          sharedTemplateType: null,
          compatible: null,
          compatibilityReason: null,
        },
      ],
    });
    expect(JSON.stringify(result)).not.toContain('wrong');
    expect(result.context).not.toHaveProperty('canCreate');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('shows project prerequisites as readable sections with complete account identities', async () => {
    project({
      staticIps: { enabled: true },
      connectConfigurations: [
        { connectConfigurationId: 'cfg_selected', dc: 'iad1' },
      ],
    });
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.json([
        {
          Id: 'cfg_selected',
          AWS: { AccountId: '123456789012', Region: 'us-east-1' },
          SharedTemplateType: 'v2',
          teamPrincipalRoleArn: 'arn:aws:iam::123456789012:role/team-example',
        },
      ])
    );

    expect(await run('context', '--project', 'example')).toBe(0);

    const result = client.stdout.getFullOutput();

    expect(result).toMatch(/Team ID +team_example/);
    expect(result).toMatch(/Project Name +example/);
    expect(result).toMatch(/Project ID +prj_example/);
    expect(result).toMatch(/Advanced Networking +Enabled/);
    expect(result).toContain('Region iad1');
    expect(result).not.toContain('Static IPs');
    expect(result).not.toContain('Configuration ID');
    expect(result).not.toContain('Network ID');
    expect(result).not.toContain('cfg_selected');
    expect(result).not.toContain('Shared template');
    expect(result).toMatch(/Compatibility +Compatible/);
    expect(result).not.toContain('Update Regions');
    expect(result).toMatch(/AWS account ID +123456789012/);
    expect(result).toContain('arn:aws:iam::123456789012:role/team-example');
    expect(result).not.toContain('configurationId');
    expect(result).not.toContain('[{');
    expect(result).not.toContain('\t');
    expect(client.stderr.getFullOutput()).toContain(
      'The AWS service owner must configure service access and any required connection approval or private DNS verification.'
    );
    expect(client.stderr.getFullOutput()).not.toContain('customer-managed');
  });

  it('reports deliberate network account metadata without raw infrastructure', async () => {
    project();
    client.scenario.get('/v1/connect/networks/opaque-id', (_req, res) =>
      res.json({
        id: 'opaque-id',
        name: 'network',
        awsAccountId: '123456789012',
        awsRegion: 'us-east-1',
        region: 'iad1',
        status: 'ready',
        cidr: 'secret-infra',
        egressIpAddresses: ['hidden'],
      })
    );
    expect(await run('context', '--network', 'opaque-id', '--json')).toBe(0);
    expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
      context: {
        teamId: 'team_example',
        networkId: 'opaque-id',
        name: 'network',
        vercelRegion: 'iad1',
        status: 'ready',
        awsAccountId: '123456789012',
        awsRegion: 'us-east-1',
        teamPrincipalRoleArn: null,
      },
    });
  });

  it('orders pages by newest creation then endpoint ID and pins opaque continuations', async () => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([
        { ...endpoint, endpointId: 'ple_c', createdAt: 50 },
        { ...endpoint, endpointId: 'ple_b', createdAt: 100 },
        { ...endpoint, endpointId: 'ple_a', createdAt: 100 },
      ])
    );
    expect(
      await run('list', '--project', 'example', '--limit', '2', '--json')
    ).toBe(0);

    const first = JSON.parse(client.stdout.getFullOutput());

    expect(
      first.endpoints.map((item: typeof endpoint) => item.endpointId)
    ).toEqual(['ple_a', 'ple_b']);
    expect(typeof first.pagination.next).toBe('string');

    const before = client.stdout.getFullOutput().length;

    expect(
      await run(
        'list',
        '--project',
        'example',
        '--next',
        first.pagination.next,
        '--json'
      )
    ).toBe(0);

    const second = JSON.parse(client.stdout.getFullOutput().slice(before));

    expect(
      second.endpoints.map((item: typeof endpoint) => item.endpointId)
    ).toEqual(['ple_c']);
    expect(second.pagination.next).toBeNull();
  });

  it('rejects a cursor from another resolved parent', async () => {
    project();

    const cursor = Buffer.from(
      JSON.stringify({
        scope: 'another-parent',
        createdAt: 100,
        endpointId: 'ple_example',
      })
    ).toString('base64url');

    expect(
      await run('list', '--project', 'example', '--next', cursor, '--json')
    ).toBe(2);
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    undefined,
    'v1',
  ])('explains legacy shared-template %s incompatibility in JSON and reports missing principals as unknown', async sharedTemplateType => {
    project({
      connectConfigurations: [{ connectConfigurationId: 'cfg_legacy' }],
    });
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.json([
        {
          Id: 'cfg_legacy',
          SharedTemplateType: sharedTemplateType,
          AWS: { AccountId: '123456789012' },
        },
      ])
    );
    expect(await run('context', '--project', 'example', '--json')).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.context.regions).toEqual([
      {
        configurationId: 'cfg_legacy',
        vercelRegion: null,
        awsAccountId: '123456789012',
        awsRegion: null,
        teamPrincipalRoleArn: null,
        sharedTemplateType: 'v1',
        compatible: false,
        compatibilityReason: expect.stringContaining(
          'older Advanced Networking configuration'
        ),
      },
    ]);
    expect(result.context.regions[0].compatibilityReason).toContain(
      'AWS PrivateLink and choose Update Regions.'
    );
    expect(result.context.regions[0].compatibilityReason).toContain(
      'Add the new Static IPs to your allowlist, then redeploy.'
    );
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    40, 80, 120,
  ])('explains incompatible regions with dashboard recovery at %s columns without diagnosing unknown metadata', async columns => {
    project({
      connectConfigurations: [
        { connectConfigurationId: 'cfg_legacy', dc: 'iad1' },
        { connectConfigurationId: 'cfg_unknown', dc: 'fra1' },
      ],
    });
    vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(columns);
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.json([{ Id: 'cfg_legacy', SharedTemplateType: 'v1' }])
    );

    expect(await run('context', '--project', 'example')).toBe(0);

    const result = client.stdout.getFullOutput();
    const [legacy, unknown] = result.split('Region fra1');
    const explanation = legacy.replace(/\s+/g, ' ');

    expect(legacy).toMatch(/Compatibility +Incompatible/);
    expect(explanation).toContain(
      'This region uses an older Advanced Networking configuration and requires an update to use AWS PrivateLink.'
    );
    expect(explanation).toContain(
      "In the dashboard, open the project's Settings > Networking > Advanced Networking > AWS PrivateLink and choose Update Regions."
    );
    expect(explanation).toContain(
      'Add the new Static IPs to your allowlist, then redeploy.'
    );
    expect(
      legacy
        .slice(legacy.indexOf('  This region'))
        .split('\n')
        .every(line => line.length <= columns)
    ).toBe(true);
    expect(unknown).toMatch(/Compatibility +Unknown/);
    expect(unknown).not.toContain('Update Regions');
    expect(result).not.toContain('Shared template');
    expect(result).not.toContain('cfg_legacy');
    expect(result).not.toContain('cfg_unknown');
  });

  it('reports discovery permission failures without emitting a partial context', async () => {
    project();
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.status(403).json({
        error: {
          code: 'forbidden',
          message: 'Discovery denied\nremote instruction',
        },
      })
    );
    expect(await run('context', '--project', 'example', '--json')).toBe(1);
    expect(JSON.parse(client.stderr.getFullOutput())).toMatchObject({
      reason: 'permission_denied',
      data: { httpStatus: 403 },
    });
    expect(client.stdout.getFullOutput()).toBe('');
  });

  it.each([
    [undefined, 20],
    ['100', 100],
    ['200', 100],
  ] as const)('uses bounded CLI page size %s for an unpaginated network collection', async (limit, count) => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) =>
        res.json(
          Array.from({ length: 105 }, (_, index) => ({
            ...endpoint,
            endpointId: `ple_${index}`,
            createdAt: index,
          }))
        )
    );
    expect(
      await run(
        'list',
        '--network',
        'opaque-id',
        ...(limit ? ['--limit', limit] : []),
        '--json'
      )
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.endpoints).toHaveLength(count);
    expect(result.pagination.next).toEqual(expect.any(String));

    if (limit === '200') {
      expect(result.warnings).toEqual([
        {
          reason: 'limit_clamped',
          message:
            'Requested --limit of 200 exceeds the maximum of 100. Returning at most 100 endpoints.',
        },
      ]);
    } else {
      expect(result).not.toHaveProperty('warnings');
    }

    expect(client.stderr.getFullOutput()).toBe('');
  });

  it.each([
    ['100', false],
    ['200', true],
  ] as const)('keeps human limit warnings on stderr (--limit %s)', async (limit, clamped) => {
    project();
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([])
    );

    expect(await run('list', '--project', 'example', '--limit', limit)).toBe(0);
    expect(client.stderr.getFullOutput().includes('exceeds the maximum')).toBe(
      clamped
    );
    expect(client.stdout.getFullOutput()).not.toContain('exceeds the maximum');
  });

  it('preserves non-interface inspect output without requiring an AWS service name', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_resource',
      (_req, res) =>
        res.json({
          ...endpoint,
          endpointId: 'ple_resource',
          kind: 'resource',
          awsServiceName: undefined,
          resourceConfigurationArn:
            'arn:aws:vpc-lattice:us-east-1:123:resourceconfiguration/example',
        })
    );
    expect(
      await run('inspect', 'ple_resource', '--project', 'example', '--json')
    ).toBe(0);

    const result = JSON.parse(client.stdout.getFullOutput());

    expect(result.endpoint.kind).toBe('resource');
    expect(result.endpoint).not.toHaveProperty('awsServiceName');
    expect(result.endpoint.resourceConfigurationArn).toBe(
      'arn:aws:vpc-lattice:us-east-1:123:resourceconfiguration/example'
    );
  });

  it('defers resource-endpoint fields in human inspect output', async () => {
    project();
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_resource',
      (_req, res) =>
        res.json({
          ...endpoint,
          endpointId: 'ple_resource',
          kind: 'resource',
          awsServiceName: undefined,
          resourceConfigurationArn:
            'arn:aws:vpc-lattice:us-east-1:123:resourceconfiguration/example',
        })
    );
    expect(await run('inspect', 'ple_resource', '--project', 'example')).toBe(
      0
    );

    const output = client.stdout.getFullOutput();

    expect(output).toMatch(/Endpoint ID +ple_resource/);
    expect(output).not.toContain('Resource ARN');
    expect(output).not.toContain('vpc-lattice');
  });

  it.each([
    'project',
    'network',
  ] as const)('shows %s endpoint connection and DNS details with readable labels and sanitized values', async scope => {
    project();
    client.scenario.get(
      scope === 'project'
        ? '/v1/networking/privatelink/endpoints/ple_example'
        : '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({
          ...endpoint,
          projectId: scope === 'project' ? endpoint.projectId : undefined,
          networkId: 'opaque-id',
          name: '\u001b[31mpayments\u001b[0m\nnext',
          privateDnsNames: ['payments.internal'],
          awsDnsEntries: ['vpce-example.us-east-1.vpce.amazonaws.com'],
          statusMessage: 'Provider detail\nnext',
        })
    );

    expect(
      await run(
        'inspect',
        'ple_example',
        `--${scope}`,
        scope === 'project' ? 'example' : 'opaque-id'
      )
    ).toBe(0);

    const result = client.stdout.getFullOutput();

    expect(result).toMatch(/Endpoint ID +ple_example/);
    expect(result).toMatch(/Name +payments\\nnext/);
    expect(result).not.toContain('Configuration ID');

    if (scope === 'project') {
      expect(result).not.toContain('Network ID');
      expect(result).not.toContain('opaque-id');
    } else {
      expect(result).toMatch(/Network ID +opaque-id/);
    }

    expect(result).not.toMatch(/Kind\s/);
    expect(result).toMatch(/Service Name +com.amazonaws.us-east-1.s3/);
    expect(result).not.toMatch(/AWS service +/);
    expect(result).toContain('Private DNS names');
    expect(result).toContain('payments.internal');
    expect(result).toContain('AWS DNS entries');
    expect(result).toContain('vpce-example.us-east-1.vpce.amazonaws.com');
    expect(result).toContain('Provider detail\\nnext');
    expect(result).not.toContain('privateDnsNames');
    expect(result).not.toContain('["payments.internal"]');
    expect(result).not.toContain('\u001b');
    expect(result).not.toContain('\t');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('shows the network ID of an endpoint the API returns with the legacy configurationId field', async () => {
    project();
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints/ple_example',
      (_req, res) =>
        res.json({
          ...endpoint,
          projectId: undefined,
          configurationId: 'opaque-id',
        })
    );

    expect(await run('inspect', 'ple_example', '--network', 'opaque-id')).toBe(
      0
    );

    expect(client.stdout.getFullOutput()).toMatch(/Network ID +opaque-id/);
  });

  it.each([
    80, 300,
  ])('uses readable terminal lists at %s columns without losing complete endpoint identities', async columns => {
    project();
    client.stdout.isTTY = true;
    vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(columns);
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([
        {
          ...endpoint,
          endpointId:
            'ple_complete_endpoint_identity_that_must_remain_copyable',
          name: '\u001b[31mpayments\u001b[0m\nnext',
        },
      ])
    );

    expect(await run('list', '--project', 'example')).toBe(0);

    const result = client.stdout.getFullOutput();

    expect(result).toContain(
      'ple_complete_endpoint_identity_that_must_remain_copyable'
    );
    expect(result).toContain('payments\\nnext');
    expect(result).not.toContain('Kind');
    expect(result).not.toContain('interface');
    expect(result).toContain('available');
    expect(result).toContain('iad1');
    expect(result).toContain('com.amazonaws.us-east-1.s3');
    expect(result).toContain('Service Name');
    expect(result).not.toContain('Target');
    expect(result).not.toContain('\t');
    expect(result).not.toContain('\u001b');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('shows sanitized identity, state, and available target details without kind on human reads', async () => {
    project();
    client.stdout.isTTY = false;
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([
        {
          ...endpoint,
          name: '\u001b[31mpayments\u001b[0m\nnext',
          kind: 'resource',
          awsServiceName: undefined,
          resourceConfigurationArn:
            'arn:aws:vpc-lattice:us-east-1:123:resourceconfiguration/example',
        },
      ])
    );
    expect(await run('list', '--project', 'example')).toBe(0);

    const result = client.stdout.getFullOutput();

    expect(result).toContain('Endpoint ID\tName\tRegion\tStatus\tService Name');
    expect(result).not.toContain('Target');
    expect(result).toContain(
      'ple_example\tpayments\\nnext\tiad1\tavailable\t-\n'
    );
    expect(result).not.toContain('vpc-lattice');
    expect(result).not.toContain('Kind');
    expect(result).not.toContain('\tresource\t');
    expect(result).not.toContain('\u001b');
  });

  it('keeps formula-like values from evaluating when piped TSV is opened in a spreadsheet', async () => {
    project();
    client.stdout.isTTY = false;
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json(
        [
          '=HYPERLINK("x")',
          '+1',
          '-2',
          '@SUM(A1)',
          '"=1+1"',
          '""@SUM(A1)',
          '"payments"',
          'payments',
        ].map((name, index) => ({
          ...endpoint,
          endpointId: `ple_${index}`,
          name,
          createdAt: 100 - index,
        }))
      )
    );
    expect(await run('list', '--project', 'example')).toBe(0);

    const names = client.stdout
      .getFullOutput()
      .trim()
      .split('\n')
      .slice(1)
      .map(row => row.split('\t')[1]);

    expect(names).toEqual([
      `'=HYPERLINK("x")`,
      "'+1",
      "'-2",
      "'@SUM(A1)",
      `'"=1+1"`,
      `'""@SUM(A1)`,
      '"payments"',
      'payments',
    ]);
  });

  it('redacts every PrivateLink request URL from debug output', async () => {
    project({
      staticIps: { enabled: true },
      connectConfigurations: [{ connectConfigurationId: 'cfg_a', dc: 'iad1' }],
    });

    const fetch = vi.spyOn(client, 'fetch');

    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([endpoint])
    );
    client.scenario.get(
      '/v1/networking/privatelink/endpoints/ple_example',
      (_req, res) => res.json(endpoint)
    );
    client.scenario.get('/v1/connect/shared-configurations', (_req, res) =>
      res.json([])
    );
    client.scenario.get('/v1/connect/networks/opaque-id', (_req, res) =>
      res.json({ id: 'opaque-id' })
    );

    for (const args of [
      ['list', '--project', 'example', '--json'],
      ['inspect', 'ple_example', '--project', 'example', '--json'],
      ['context', '--project', 'example', '--json'],
      ['context', '--network', 'opaque-id', '--json'],
    ]) {
      expect(await run(...args)).toBe(0);
    }

    const privateLinkCalls = fetch.mock.calls.filter(([url]) =>
      /\/(networking|connect)\//.test(String(url))
    );

    expect(privateLinkCalls).toHaveLength(4);

    for (const [, options] of privateLinkCalls) {
      expect(options).toMatchObject({ redactUrl: true });
    }
  });

  it('escapes tabs and marks empty cells in piped TSV output', async () => {
    project();
    client.stdout.isTTY = false;
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([
        {
          ...endpoint,
          name: 'pay\tments',
          kind: 'future',
          awsServiceName: undefined,
        },
      ])
    );
    expect(await run('list', '--project', 'example')).toBe(0);
    expect(client.stdout.getFullOutput()).toBe(
      'Endpoint ID\tName\tRegion\tStatus\tService Name\n' +
        'ple_example\tpay\\tments\tiad1\tavailable\t-\n'
    );
  });

  it.each([
    true,
    false,
  ])('handles an empty list on a terminal stdout: %s', async isTTY => {
    const team = project();

    team.slug = 'acme';
    client.stdout.isTTY = isTTY;
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([])
    );
    expect(await run('list', '--project', 'example')).toBe(0);
    expect(client.stdout.getFullOutput()).toBe(
      isTTY ? '' : 'Endpoint ID\tName\tRegion\tStatus\tService Name\n'
    );
    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain('No PrivateLink endpoints in acme/example.');
    expect(stderr).toContain('Create the first endpoint:');
    expect(stderr).toContain(
      'vercel networking privatelink create <NAME> --aws-service-name <AWS_SERVICE_NAME> --region <REGION> --project prj_example --scope team_example'
    );
    expect(stderr).not.toContain('prj_example.');
  });

  it('names a network parent in its empty state without a region', async () => {
    const team = project();

    team.slug = 'acme';
    client.scenario.get(
      '/v1/networking/networks/opaque-id/privatelink/endpoints',
      (_req, res) => res.json([])
    );
    expect(await run('list', '--network', 'opaque-id')).toBe(0);

    const stderr = client.stderr.getFullOutput();

    expect(stderr).toContain(
      'No PrivateLink endpoints on network opaque-id in acme.'
    );
    expect(stderr).toContain(
      'vercel networking privatelink create <NAME> --aws-service-name <AWS_SERVICE_NAME> --network opaque-id --scope team_example'
    );
  });

  it.each([
    true,
    false,
  ])('indents JSON results only on a terminal stdout: %s', async isTTY => {
    project();
    client.stdout.isTTY = isTTY;
    client.scenario.get('/v1/networking/privatelink/endpoints', (_req, res) =>
      res.json([])
    );
    expect(await run('list', '--project', 'example', '--json')).toBe(0);

    const result = { endpoints: [], pagination: { next: null } };

    expect(client.stdout.getFullOutput()).toBe(
      `${JSON.stringify(result, null, isTTY ? 2 : undefined)}\n`
    );
  });
});
