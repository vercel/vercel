import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../../mocks/client';
import {
  formatBlocking,
  formatMonitoring,
  formatPageIntegrityTable,
  getPageIntegrityEnabledState,
} from '../../../../src/util/page-integrity/format';
import type {
  PageIntegrityConfig,
  PageIntegrityConnectSrcResource,
  PageIntegrityHeaderResource,
  PageIntegrityResource,
  PageIntegrityScriptResource,
} from '../../../../src/util/page-integrity/types';

const lastSeen = Date.UTC(2026, 9, 14, 12, 30);
const isoLastSeen = '2026-10-14T12:30:00.000Z';

function render(...args: Parameters<typeof formatPageIntegrityTable>) {
  return formatPageIntegrityTable(...args).rendered;
}
const script: PageIntegrityScriptResource = {
  kind: 'script',
  id: 'https://example.com/script.js',
  status: 'pending',
  justification: null,
  modifiedBy: null,
  modifiedAt: null,
  firstSeen: lastSeen - 1000,
  lastSeen,
  lastChecked: lastSeen,
  source: 'crawler',
  contentHash: null,
};
const connection: PageIntegrityConnectSrcResource = {
  ...script,
  kind: 'connectSrc',
  id: 'https://api.example.com',
  seenInProduction: true,
  seenInPreview: false,
};
const header: PageIntegrityHeaderResource = {
  kind: 'header',
  id: 'content-security-policy',
  headerName: 'content-security-policy',
  approved: [
    {
      hash: `sha256-${'a'.repeat(64)}`,
      value: "default-src 'self'",
      modifiedBy: 'user_test',
      modifiedAt: lastSeen,
    },
    {
      hash: 'auto-approved-hash',
      value: "script-src 'self'",
      modifiedBy: 'system:first-party-auto-approve',
      modifiedAt: lastSeen,
    },
  ],
  rejected: [
    {
      hash: 'rejected-hash',
      value: null,
      modifiedBy: 'system:first-party-auto-approve',
      modifiedAt: lastSeen,
    },
  ],
  pending: [
    {
      hash: 'pending-hash',
      value: "default-src 'none'",
      firstSeen: lastSeen - 1000,
      lastSeen,
      observationCount: 5,
      sampleDeploymentId: null,
      samplePath: null,
    },
  ],
};

beforeEach(() => {
  client.stdout.isTTY = false;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(lastSeen + 3 * 60 * 60 * 1000);
});

afterEach(() => {
  vi.useRealTimers();
});

describe('getPageIntegrityEnabledState', () => {
  const path = { match: 'equals', value: '/checkout' };
  const config: PageIntegrityConfig = {
    enabled: true,
    mode: 'report-only',
    enforcementScope: 'all',
    enforcePercentage: 0,
    enabledForPaths: [path],
  };

  it.each([
    {
      name: 'monitoring only',
      config,
      json: {
        monitoring: { enabled: true, paths: [path] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      monitoring: '1 path',
      blocking: 'Disabled',
    },
    {
      name: 'disabled',
      config: { ...config, enabled: false, mode: 'enforce' as const },
      json: {
        monitoring: { enabled: false, paths: [] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      monitoring: 'Disabled',
      blocking: 'Disabled',
    },
    {
      name: 'enabled without monitored paths',
      config: { ...config, enabledForPaths: [] },
      json: {
        monitoring: { enabled: false, paths: [] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      monitoring: 'Disabled',
      blocking: 'Disabled',
    },
    {
      name: 'enforce mode at 0%',
      config: { ...config, mode: 'enforce' as const },
      json: {
        monitoring: { enabled: true, paths: [path] },
        blocking: { enabled: false, percentage: 0, scope: 'all' },
      },
      monitoring: '1 path',
      blocking: 'Disabled',
    },
    {
      name: 'partial non-production blocking',
      config: {
        ...config,
        mode: 'enforce' as const,
        enforcePercentage: 50,
        enforcementScope: 'preview' as const,
        enabledForPaths: [path, { match: 'regex', value: '^/cart' }],
      },
      json: {
        monitoring: {
          enabled: true,
          paths: [path, { match: 'regex', value: '^/cart' }],
        },
        blocking: { enabled: true, percentage: 50, scope: 'preview' },
      },
      monitoring: '2 paths',
      blocking: '50% non-production',
    },
    {
      name: 'full blocking',
      config: { ...config, mode: 'enforce' as const, enforcePercentage: 100 },
      json: {
        monitoring: { enabled: true, paths: [path] },
        blocking: { enabled: true, percentage: 100, scope: 'all' },
      },
      monitoring: '1 path',
      blocking: 'Enabled',
    },
    {
      name: 'full non-production blocking',
      config: {
        ...config,
        mode: 'enforce' as const,
        enforcePercentage: 100,
        enforcementScope: 'preview' as const,
      },
      json: {
        monitoring: { enabled: true, paths: [path] },
        blocking: { enabled: true, percentage: 100, scope: 'preview' },
      },
      monitoring: '1 path',
      blocking: 'Non-production',
    },
  ])('separates monitoring and blocking when $name', ({
    config,
    json,
    monitoring,
    blocking,
  }) => {
    const enabledState = getPageIntegrityEnabledState(config);
    expect(enabledState).toEqual(json);
    expect(formatMonitoring(enabledState)).toBe(monitoring);
    expect(formatBlocking(enabledState)).toBe(blocking);
  });
});

describe('formatPageIntegrityTable', () => {
  it('renders scripts as unpadded TSV using stdout presentation only', () => {
    client.stdin.isTTY = true;
    client.stderr.isTTY = true;
    expect(render(client, 'scripts', [script])).toBe(
      `URL\tStatus\tObserved In\tLast Seen\n${script.id}\tNeeds review\t—\t${isoLastSeen}`
    );
    expect(client.stdout.getFullOutput()).toBe('');
    expect(client.stderr.getFullOutput()).toBe('');
  });

  it('renders the connection column and observed environments', () => {
    const resources = [
      connection,
      { ...connection, seenInProduction: false, seenInPreview: true },
      { ...connection, seenInPreview: true },
      { ...connection, seenInProduction: false },
    ];
    expect(render(client, 'connections', resources)).toBe(
      [
        'Connection\tStatus\tObserved In\tLast Seen',
        ...['Production', 'Preview', 'Both', '—'].map(
          environment =>
            `${connection.id}\tNeeds review\t${environment}\t${isoLastSeen}`
        ),
      ].join('\n')
    );
  });

  it.each([
    ['approved', 'system:first-party-auto-approve', 'Auto-approved'],
    ['approved', 'user_test', 'Approved'],
    ['approved', null, 'Approved'],
    ['approved', 'system:other', 'Approved'],
    ['rejected', 'system:first-party-auto-approve', 'Rejected'],
    ['pending', 'system:first-party-auto-approve', 'Needs review'],
    ['future-status', null, 'future-status'],
    ['__proto__', null, '__proto__'],
    ['\u001b[31mfuture-status\u001b[0m', null, 'future-status'],
  ] as const)('formats %s modified by %s as %s', (status, modifiedBy, label) => {
    for (const collection of ['scripts', 'connections'] as const) {
      const resource = collection === 'scripts' ? script : connection;
      const output = render(client, collection, [
        { ...resource, status, modifiedBy },
      ]);
      expect(output.split('\n')[1].split('\t')[1]).toBe(label);
    }
  });

  it.each([
    false,
    true,
  ])('reports header groups with no hashes as empty (TTY: %s)', isTTY => {
    client.stdout.isTTY = isTTY;
    expect(
      formatPageIntegrityTable(client, 'headers', [
        { ...header, approved: [], rejected: [], pending: [] },
      ])
    ).toEqual({
      rendered: isTTY ? '' : 'Header\tValue\tHash\tStatus\tLast Seen',
      empty: true,
    });
  });

  it('expands all header hashes without treating review time as observation time', () => {
    expect(render(client, 'headers', [header])).toBe(
      [
        'Header\tValue\tHash\tStatus\tLast Seen',
        `${header.headerName}\tdefault-src 'self'\tsha256-aaaaaaaaaaaa…\tApproved\t—`,
        `${header.headerName}\tscript-src 'self'\tauto-approved-hash\tAuto-approved\t—`,
        `${header.headerName}\t(absent)\trejected-hash\tRejected\t—`,
        `${header.headerName}\tdefault-src 'none'\tpending-hash\tNeeds review\t${isoLastSeen}`,
      ].join('\n')
    );
  });

  for (const isTTY of [false, true]) {
    describe(isTTY ? 'TTY' : 'non-TTY', () => {
      beforeEach(() => {
        client.stdout.isTTY = isTTY;
      });

      it.each([
        'approved',
        'rejected',
        'pending',
      ] as const)('labels absent %s header values without changing empty strings', status => {
        const output = render(client, 'headers', [
          {
            ...header,
            approved: [],
            rejected: [],
            pending: [],
            [status]: [
              { ...header[status][0], value: null },
              { ...header[status][0], value: '' },
            ],
          },
        ]);
        const lines = output.split('\n');
        expect(lines).toHaveLength(3);
        expect(lines[1]).toContain('(absent)');
        expect(lines[2]).not.toContain('(absent)');
        if (!isTTY) {
          expect(lines[1].split('\t')[1]).toBe('(absent)');
          expect(lines[2].split('\t')[1]).toBe('');
        }
      });

      it('preserves full long URLs and Unicode values', () => {
        const url = `https://example.com/${'long-path/'.repeat(30)}東京.js`;
        expect(render(client, 'scripts', [{ ...script, id: url }])).toContain(
          url
        );
        const output = render(client, 'headers', [
          {
            ...header,
            approved: [{ ...header.approved[0], value: '東京 café 🔒' }],
          },
        ]);
        expect(output).toContain('東京 café 🔒');
      });

      it.each([
        'scripts',
        'headers',
        'connections',
      ] as const)('sanitizes remote cells in %s before layout', collection => {
        const malicious = '\u001b[31mred\u001b[0m\nnext';
        const safe = 'red\\nnext';
        const resource: PageIntegrityResource =
          collection === 'headers'
            ? {
                ...header,
                headerName: malicious,
                approved: [],
                rejected: [],
                pending: [
                  { ...header.pending[0], hash: malicious, value: malicious },
                ],
              }
            : {
                ...(collection === 'scripts' ? script : connection),
                id: malicious,
              };
        const output = render(client, collection, [resource]);
        const lines = output.split('\n');
        expect(lines).toHaveLength(2);
        const cells = lines[1].trimEnd().split(isTTY ? / {2,}/ : '\t');
        expect(cells).toEqual(
          collection === 'headers'
            ? [safe, safe, safe, 'Needs review', isTTY ? '3h' : isoLastSeen]
            : [
                safe,
                'Needs review',
                collection === 'scripts' ? '—' : 'Production',
                isTTY ? '3h' : isoLastSeen,
              ]
        );
      });
    });
  }

  it('renders a borderless aligned TTY table without tabs', () => {
    client.stdout.isTTY = true;
    client.stdin.isTTY = false;
    client.stderr.isTTY = false;
    const output = render(client, 'scripts', [script]);
    const lines = output.split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/^URL +Status +Observed In +Last Seen/);
    expect(lines[1].trimEnd()).toMatch(
      /^https:\/\/example\.com\/script\.js +Needs review +— +3h$/
    );
    expect(lines[0].indexOf('Status')).toBe(lines[1].indexOf('Needs review'));
    expect(lines[0].indexOf('Last Seen')).toBe(lines[1].indexOf('3h'));
    expect(output).not.toMatch(/[\t│┌┐└┘]/);
  });

  it.each([
    [0, '0ms'],
    [6 * 24 * 60 * 60 * 1000, '6d'],
    [7 * 24 * 60 * 60 * 1000, 'Oct 14, 2026'],
  ])('shows a TTY age %sms after last seen as %s', (age, label) => {
    client.stdout.isTTY = true;
    vi.setSystemTime(lastSeen + age);
    const output = render(client, 'scripts', [script]);
    expect(output.split('\n')[1].trimEnd()).toMatch(new RegExp(` ${label}$`));
    expect(output).not.toContain(isoLastSeen);
  });
});
