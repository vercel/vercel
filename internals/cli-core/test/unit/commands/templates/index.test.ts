import {
  reportTemplateProgress,
  withTemplateStage,
} from '../../../../src/commands/templates/progress';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Client from '../../../../src/util/client';
import { TelemetryEventStore } from '../../../../src/util/telemetry';
import templates from '../../../../src/commands/templates';
import output from '../../../../src/output-manager';
import stripAnsi from 'strip-ansi';
import { TemplateError } from '../../../../src/commands/templates/errors';
import { template } from './fixture';
import { PromptCanceledError } from '../../../../src/util/input/prompt-cancellation';

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  search: vi.fn(),
  deploy: vi.fn(),
  write: vi.fn(),
  stderr: vi.fn(),
}));
vi.mock('../../../../src/commands', () => ({
  getCommandAliases: (command: { name: string; aliases: string[] }) => [
    command.name,
    ...command.aliases,
  ],
}));
vi.mock('../../../../src/commands/templates/catalog', () => ({
  getTemplate: mocks.get,
  searchCatalog: mocks.search,
}));
vi.mock('../../../../src/commands/templates/deploy', () => ({
  deployTemplate: mocks.deploy,
}));

const RELATED_SEARCHES = (query: string) =>
  `    Search the docs:\n    vercel docs search ${query}\n\n    Search Knowledge Base guides:\n    vercel kb search ${query}\n`;

function client(args: string[], nonInteractive = false, isTTY = false) {
  return {
    argv: ['node', 'vercel', 'templates', ...args],
    config: {},
    nonInteractive,
    stdout: { write: mocks.write, isTTY },
    stderr: { write: mocks.stderr },
    telemetryEventStore: new TelemetryEventStore({
      config: { enabled: true },
      isDebug: false,
    }),
  } as unknown as Client;
}
beforeEach(() => {
  vi.clearAllMocks();
  output.initialize({
    quiet: false,
    debug: false,
    stream: { write: mocks.stderr, isTTY: false } as never,
  });
  for (const method of [
    'log',
    'debug',
    'warning',
    'print',
    'error',
    'fatal',
    'success',
  ] as const)
    vi.spyOn(output, method);
  mocks.get.mockResolvedValue(template);
  mocks.search.mockResolvedValue({
    templates: [],
    page: 0,
    limit: 20,
    hasMore: false,
    next: null,
  });
});
describe('templates command', () => {
  describe.each([false, true])('nonInteractive=%s', nonInteractive => {
    it('writes human search results to stdout without selecting JSON', async () => {
      mocks.search.mockResolvedValue({
        templates: [template],
        page: 0,
        limit: 20,
        hasMore: false,
      });
      expect(
        await templates(client(['search', 'starter'], nonInteractive))
      ).toBe(0);
      expect(mocks.write.mock.calls.map(([text]) => text).join('')).toBe(
        'Slug\tName\tFramework\tDeployable\nstarter\tStarter\tNext.js\tYes\n'
      );
      expect(output.log).not.toHaveBeenCalled();
      // The other searches go to stderr, so stdout stays the table alone.
      expect(output.print).toHaveBeenCalledTimes(1);
      expect(output.print).toHaveBeenCalledWith(
        `\n  Next steps:\n${RELATED_SEARCHES('starter')}`
      );
    });

    it('writes search results as a table on a terminal', async () => {
      mocks.search.mockResolvedValue({
        templates: [
          template,
          {
            ...template,
            slug: 'blocked',
            name: 'Blocked',
            framework: [],
            deployment: { eligible: false, reasons: ['Use the website.'] },
          },
        ],
        page: 0,
        limit: 20,
        hasMore: false,
      });
      expect(
        await templates(client(['search', 'starter'], nonInteractive, true))
      ).toBe(0);
      const lines = stripAnsi(
        mocks.write.mock.calls.map(([text]) => text).join('')
      )
        .trimEnd()
        .split('\n');
      expect(lines).toHaveLength(3);
      expect(lines[0]).toMatch(
        /^ {2}Slug {3,}Name {3,}Framework {3,}Deployable$/
      );
      expect(lines[1]).toMatch(
        /^ {2}starter {3,}Starter {3,}Next\.js {3,}Yes$/
      );
      expect(lines[2]).toMatch(/^ {2}blocked {3,}Blocked {3,}- {3,}No$/);
      expect(lines.join('\n')).not.toContain('\t');
    });

    it('writes the complete human inspection to stdout', async () => {
      mocks.get.mockResolvedValue({
        ...template,
        demoUrl: 'https://demo.example.com',
        overview: 'Template overview',
        manifest: {
          ...template.manifest,
          projects: [
            {
              name: 'web',
              rootDirectory: 'apps/web',
              buildCommand: 'pnpm build',
              installCommand: 'pnpm install',
            },
          ],
          requiredEnv: ['API_KEY'],
          resources: [
            { key: 'database', integration: 'neon', product: 'postgres' },
          ],
          blobs: [{ key: 'files', access: 'private' }],
          connectors: [
            {
              key: 'chat',
              type: 'slack',
              env: 'SLACK_CONNECTOR',
              triggers: true,
            },
          ],
        },
      });
      expect(
        await templates(client(['inspect', 'starter'], nonInteractive))
      ).toBe(0);
      const stdout = stripAnsi(
        mocks.write.mock.calls.map(([text]) => text).join('')
      );
      for (const value of [
        '  Starter\n  A starter\n\n',
        '  Slug            starter',
        '  ID              contentful-id',
        '  Source          https://github.com/acme/source',
        '  Demo            https://demo.example.com',
        '  Deployable      Yes',
        '  Projects\n  web             apps/web',
        '  Setup\n  Required values  API_KEY',
        '  Marketplace      database: neon/postgres',
        '  Blob             files: private',
        '  Connect          chat: slack → SLACK_CONNECTOR (Production triggers)',
        '  Deploy it:\n    vercel templates deploy starter --repo <OWNER/NAME>',
      ])
        expect(stdout).toContain(value);
      // The README and per-project commands are in --json only.
      for (const value of ['Template overview', 'pnpm build', 'pnpm install'])
        expect(stdout).not.toContain(value);
      expect(stdout.endsWith('\n')).toBe(true);
      expect(output.log).not.toHaveBeenCalled();
      expect(output.print).not.toHaveBeenCalled();
    });

    it('writes empty search results to stdout', async () => {
      expect(
        await templates(client(['search', 'missing'], nonInteractive))
      ).toBe(0);
      expect(mocks.write).toHaveBeenCalledWith(
        'Slug\tName\tFramework\tDeployable\n'
      );
      expect(output.print).toHaveBeenCalledWith(
        '  No templates match this search.\n'
      );
      expect(output.print).toHaveBeenCalledWith(
        `\n  Next steps:\n${RELATED_SEARCHES('missing')}`
      );
      expect(output.log).not.toHaveBeenCalled();
    });

    it('keeps human errors on stderr', async () => {
      mocks.get.mockRejectedValue(new Error('private-token'));
      expect(
        await templates(client(['inspect', 'starter'], nonInteractive))
      ).toBe(1);
      expect(mocks.write).not.toHaveBeenCalled();
      expect(output.fatal).toHaveBeenCalledWith(
        'Failed to complete the templates command.'
      );
    });

    it.each([
      ['--json'],
      ['--format', 'json'],
      ['--format', 'JSON'],
    ])('uses explicit JSON output: %j', async (...flags) => {
      expect(
        await templates(
          client(['inspect', 'starter', ...flags], nonInteractive)
        )
      ).toBe(0);
      expect(mocks.write).toHaveBeenCalledTimes(1);
      expect(JSON.parse(mocks.write.mock.calls[0][0])).toEqual({
        template,
      });
      expect(output.log).not.toHaveBeenCalled();
      expect(output.print).not.toHaveBeenCalled();
    });
  });

  it('honors the resolved explicit JSON setting', async () => {
    const invocation = client(['inspect', 'starter']);
    invocation.jsonMode = { errorWritten: false };
    expect(await templates(invocation)).toBe(0);
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toEqual({
      template,
    });
  });

  it('keeps pagination hints on stderr alongside stdout results', async () => {
    mocks.search.mockResolvedValue({
      templates: [template],
      page: 0,
      limit: 1,
      hasMore: true,
      next: '1',
    });
    expect(await templates(client(['search', 'starter'], true))).toBe(0);
    const stdout = mocks.write.mock.calls.map(([text]) => text).join('');
    expect(stdout).toContain('Starter');
    expect(stdout).not.toContain('Next page');
    expect(stdout).not.toContain('Search');
    expect(output.print).toHaveBeenCalledWith(
      `\n  Next steps:\n    Next page:\n    vercel templates search starter --next 1\n\n${RELATED_SEARCHES('starter')}`
    );
    expect(output.log).not.toHaveBeenCalled();
  });

  it('keeps only the next page when guidance is off', async () => {
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    mocks.search.mockResolvedValue({
      templates: [template],
      page: 0,
      limit: 1,
      hasMore: true,
      next: '1',
    });
    try {
      expect(await templates(client(['search', 'starter'], true))).toBe(0);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(output.print).toHaveBeenCalledTimes(1);
    expect(output.print).toHaveBeenCalledWith(
      '\n  Next page:\n    vercel templates search starter --next 1\n'
    );
  });

  it('offers no other searches with --json', async () => {
    expect(await templates(client(['search', 'starter', '--json']))).toBe(0);
    expect(output.print).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.write.mock.calls[0][0])).not.toHaveProperty('next');
  });

  it('rejects the unshipped get alias and points to canonical commands', async () => {
    expect(await templates(client(['get', 'starter', '--json']))).toBe(2);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
      reason: 'unknown_command',
      message: 'Please specify a valid subcommand: search | inspect | deploy',
    });
  });
  it('searches without auth and produces one JSON object on stdout', async () => {
    expect(
      await templates(client(['search', 'ai chatbot', '--format', 'json']))
    ).toBe(0);
    expect(mocks.search).toHaveBeenCalledWith(
      'ai chatbot',
      expect.objectContaining({ '--format': 'json' })
    );
    expect(mocks.write).toHaveBeenCalledTimes(1);
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
      templates: [],
      pagination: { next: null },
    });
  });
  it.each([
    [
      'search',
      'ai chatbot',
      '--framework',
      'next.js',
      '--type',
      'starter',
      '--limit',
      '5',
      '--next',
      '1',
    ],
    [
      'search',
      '--framework=next.js',
      '--type=starter',
      '-n',
      '5',
      '--next',
      '1',
      'ai chatbot',
    ],
  ])('routes filtered searches using strictly parsed positionals: %j', async (...args) => {
    expect(await templates(client([...args, '--json']))).toBe(0);
    expect(mocks.search).toHaveBeenCalledWith(
      'ai chatbot',
      expect.objectContaining({
        '--framework': 'next.js',
        '--type': 'starter',
        '--limit': 5,
      })
    );
    expect(mocks.search.mock.calls[0][1]['--next']).toBe('1');
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
      templates: [],
      pagination: { next: null },
    });
  });
  it.each([
    {
      args: ['deploy', 'starter', '--repo', 'acme/site'],
      flags: { '--repo': 'acme/site' },
    },
    { args: ['deploy', 'starter', '--yes'], flags: { '--yes': true } },
    {
      args: ['deploy', '--resume', 'run-123', 'starter'],
      flags: { '--resume': 'run-123' },
    },
    {
      args: [
        'deploy',
        '--repo=acme/site',
        '--config',
        'inputs.json',
        '--public',
        '--prod',
        '-y',
        'starter',
      ],
      flags: {
        '--repo': 'acme/site',
        '--config': 'inputs.json',
        '--public': true,
        '--prod': true,
        '--yes': true,
      },
    },
  ])('passes deployment flags and the exact identifier to execution: $args', async ({
    args,
    flags,
  }) => {
    mocks.deploy.mockResolvedValue({
      repository: 'https://github.com/acme/site',
      deployments: [],
      runId: 'run-123',
    });
    const invocation = client([...args, '--json']);
    expect(await templates(invocation)).toBe(0);
    expect(mocks.deploy).toHaveBeenCalledWith(
      invocation,
      'starter',
      expect.objectContaining(flags)
    );
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
      outcome: 'deployed',
    });
  });
  it.each([
    ['search', 'first', 'second', '--framework', 'next.js'],
    ['search', 'starter', '--page', '1'],
    ['deploy', '--repo', 'acme/site', '--yes'],
    ['deploy', 'starter', '--repo', 'acme/site', '--unknown', 'value'],
  ])('rejects invalid arguments after leaf parsing: %j', async (...args) => {
    expect(await templates(client([...args, '--json'], true))).toBe(2);
    expect(mocks.search).not.toHaveBeenCalled();
    expect(mocks.deploy).not.toHaveBeenCalled();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
      reason: 'invalid_arguments',
    });
  });
  it('uses exact identifiers for inspection', async () => {
    expect(
      await templates(client(['inspect', 'contentful-id', '--json'], true))
    ).toBe(0);
    expect(mocks.get).toHaveBeenCalledWith('contentful-id');
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
      template: { id: 'contentful-id' },
    });
  });
  it('keeps early routing errors in normalized JSON output', async () => {
    expect(await templates(client(['unknown', '--format', 'JSON']))).toBe(2);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
      status: 'error',
      reason: 'unknown_command',
    });
    expect(output.fatal).not.toHaveBeenCalled();
  });
  it('rejects invalid arguments without invoking deployment', async () => {
    expect(
      await templates(client(['deploy', 'starter', '--unknown', 'value'], true))
    ).toBe(2);
    expect(mocks.deploy).not.toHaveBeenCalled();
  });
  it('does not serialize raw upstream errors', async () => {
    mocks.get.mockRejectedValue(new Error('private-token'));
    expect(
      await templates(client(['inspect', 'starter', '--json'], true))
    ).toBe(1);
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.stderr).toHaveBeenCalledOnce();
    expect(mocks.stderr.mock.calls[0][0]).not.toContain('private-token');
  });
});

it('supports the current inspect and --json interface without authentication', async () => {
  expect(await templates(client(['inspect', 'contentful-id', '--json']))).toBe(
    0
  );
  expect(mocks.get).toHaveBeenCalledWith('contentful-id');
  expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
    template: { id: 'contentful-id' },
  });
});

it('reports a safe diagnostic for unexpected provider failures without exposing their contents', async () => {
  mocks.get.mockRejectedValue(
    Object.assign(new Error('secret-provider-body'), {
      status: 503,
      code: 'secret-provider-code',
    })
  );
  expect(await templates(client(['inspect', 'starter', '--json']))).toBe(1);
  const result = JSON.parse(mocks.stderr.mock.calls[0][0]);
  expect(result.data.diagnostic).toEqual({
    category: 'http_error',
    status: 503,
  });
  expect(output.debug).toHaveBeenCalledWith(expect.stringContaining('503'));
  expect(
    JSON.stringify([mocks.write.mock.calls, vi.mocked(output.debug).mock.calls])
  ).not.toContain('secret-provider');
});

it.each([
  true,
  false,
])('returns catalog pagination independently of gallery page fields (hasMore=%s)', async hasMore => {
  mocks.search.mockResolvedValue({
    templates: [template],
    page: 2,
    limit: 1,
    hasMore,
    next: hasMore ? '3' : null,
  });
  expect(await templates(client(['search', 'starter', '--json']))).toBe(0);
  expect(JSON.parse(mocks.write.mock.calls[0][0])).toEqual({
    templates: [template],
    pagination: { next: hasMore ? '3' : null },
  });
  expect(mocks.stderr).not.toHaveBeenCalled();
});

it('keeps search filters and a clamped limit in the next-page command', async () => {
  mocks.search.mockResolvedValue({
    templates: [template],
    page: 2,
    limit: 100,
    hasMore: true,
    next: '3',
  });
  expect(
    await templates(
      client([
        'search',
        'AI agent',
        '--framework',
        'next.js',
        '--limit',
        '500',
        '--next',
        '2',
      ])
    )
  ).toBe(0);
  expect(output.print).toHaveBeenCalledWith(
    `\n  Next steps:\n    Next page:\n    vercel templates search 'AI agent' --framework next.js --limit 100 --next 3\n\n${RELATED_SEARCHES("'AI agent'")}`
  );
});

it('prints a compact deployment result on stdout with the run ID once', async () => {
  mocks.deploy.mockResolvedValue({
    repository: 'https://github.com/acme/site',
    target: 'production',
    deployments: [{ project: 'site', url: 'site.vercel.app', state: 'READY' }],
    runId: 'run-123',
  });
  expect(
    await templates(
      client(['deploy', 'starter', '--repo', 'acme/site', '--yes'])
    )
  ).toBe(0);
  const stdout = stripAnsi(mocks.write.mock.calls.flat().join(''));
  expect(stdout).toBe(
    [
      '✓ Deployed        starter',
      '  Repository      https://github.com/acme/site',
      '▲ Production      https://site.vercel.app',
      '  Run             run-123',
      '',
    ].join('\n')
  );
  expect(mocks.stderr).not.toHaveBeenCalled();
});

it('lists every project under Production with the first one marked', async () => {
  mocks.deploy.mockResolvedValue({
    repository: 'https://github.com/acme/site',
    target: 'production',
    deployments: [
      { project: 'web', url: 'web.vercel.app', state: 'READY' },
      { project: 'docs', url: 'docs.vercel.app', state: 'READY' },
    ],
    runId: 'run-123',
  });
  expect(
    await templates(
      client(['deploy', 'starter', '--repo', 'acme/site', '--yes'])
    )
  ).toBe(0);
  const stdout = stripAnsi(mocks.write.mock.calls.flat().join(''));
  expect(stdout).toContain(
    [
      '  Production',
      '▲ web             https://web.vercel.app',
      '  docs            https://docs.vercel.app',
    ].join('\n')
  );
  expect(stdout.match(/▲/g)).toHaveLength(1);
});

it.each([
  [
    'one project',
    [{ project: 'site', url: 'site.vercel.app', state: 'READY' }],
    '  Preview         https://site.vercel.app',
  ],
  [
    'several projects',
    [
      { project: 'web', url: 'web.vercel.app', state: 'READY' },
      { project: 'docs', url: 'docs.vercel.app', state: 'READY' },
    ],
    '  Preview\n  web             https://web.vercel.app\n  docs            https://docs.vercel.app',
  ],
])('labels a resumed Preview run as Preview with %s', async (_name, deployments, expected) => {
  mocks.deploy.mockResolvedValue({
    repository: 'https://github.com/acme/site',
    target: 'preview',
    deployments,
    runId: 'run-123',
  });
  expect(
    await templates(
      client(['deploy', 'starter', '--resume', 'run-123', '--yes'])
    )
  ).toBe(0);
  const stdout = stripAnsi(mocks.write.mock.calls.flat().join(''));
  expect(stdout).toContain(expected);
  expect(stdout).not.toContain('Production');
  expect(stdout).not.toContain('▲');
});

it.each([
  [
    'an unsafe slug with a usable ID',
    'starter$(id)',
    'contentful-id',
    'contentful-id',
  ],
  ['an unsafe slug and ID', 'starter$(id)', 'id; rm -rf ~', undefined],
])('only offers a deploy command for a safe selector: %s', async (_name, slug, id, selector) => {
  mocks.get.mockResolvedValue({ ...template, slug, id });
  expect(await templates(client(['inspect', 'starter']))).toBe(0);
  const stdout = stripAnsi(mocks.write.mock.calls.flat().join(''));
  if (selector)
    expect(stdout).toContain(
      `  Deploy it:\n    vercel templates deploy ${selector} --repo <OWNER/NAME>`
    );
  else expect(stdout).not.toContain('Deploy it:');
  expect(stdout).not.toMatch(/templates deploy .*\$\(id\)/);
});

it('shows why a template cannot be deployed and offers no deploy command', async () => {
  mocks.get.mockResolvedValue({
    ...template,
    description: 'Ends with a line break\n',
    deployment: {
      eligible: false,
      reasons: ['Deploy it through the website.'],
    },
  });
  expect(await templates(client(['inspect', 'starter']))).toBe(0);
  const stdout = stripAnsi(mocks.write.mock.calls.flat().join(''));
  expect(stdout).toContain(
    '  Deployable      No\n                  Deploy it through the website.'
  );
  expect(stdout).toContain('  Ends with a line break\n');
  expect(stdout).not.toContain('\\n');
  expect(stdout).not.toContain('Deploy it:');
  // A project at the repository root shows just its name.
  expect(stdout).toContain('  Projects\n  starter\n');
});

it.each([
  '--json',
  '--format=JSON',
])('suppresses deployment summaries and includes warnings in %s results', async flag => {
  mocks.deploy.mockImplementationOnce(async invocation => {
    await withTemplateStage(
      invocation,
      'Creating GitHub repository…',
      async () => {}
    );
    reportTemplateProgress(invocation, 'Created GitHub repository');
    output.log('Run: run-123');
    output.print('Team: acme\n');
    output.warning('Production notice');
    return {
      repository: 'https://github.com/acme/site',
      runId: 'run-123',
      deployments: [],
    };
  });
  const invocation = client([
    'deploy',
    'starter',
    '--repo',
    'acme/site',
    '--yes',
    flag,
  ]);
  expect(await templates(invocation)).toBe(0);
  expect(invocation.nonInteractive).toBe(true);
  expect(mocks.stderr).not.toHaveBeenCalled();
  expect(mocks.write).toHaveBeenCalledOnce();
  expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
    outcome: 'deployed',
    runId: 'run-123',
    warnings: [{ reason: 'first_deployment_production' }],
  });
});

it.each([
  false,
  true,
])('writes exactly one JSON error and preserves recovery evidence (effects=%s)', async effects => {
  mocks.deploy.mockImplementationOnce(async () => {
    output.log('Run: run-123');
    output.warning('Production notice');
    throw new TemplateError(
      effects ? 'unknown_outcome' : 'confirmation_required',
      effects
        ? 'Inspect the recorded operation.'
        : 'Confirm resource creation.',
      true,
      effects ? { runId: 'run-123', pending: 'repository', receipts: {} } : {}
    );
  });
  const invocation = client(['deploy', 'starter', '--json']);
  expect(await templates(invocation)).toBe(1);
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.stderr).toHaveBeenCalledOnce();
  expect(invocation.jsonMode?.errorWritten).toBe(true);
  expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
    status: effects ? 'error' : 'action_required',
    reason: effects ? 'unknown_outcome' : 'confirmation_required',
    userActionRequired: true,
    data: effects ? { runId: 'run-123', pending: 'repository' } : {},
  });
});

it.each([
  false,
  true,
])('reports clamped limits in the selected output mode (json=%s)', async json => {
  const warning = {
    reason: 'limit_clamped',
    message: 'Limit reduced to 100 results.',
  };
  mocks.search.mockResolvedValueOnce({
    templates: [],
    next: null,
    hasMore: false,
    warnings: [warning],
  });
  expect(
    await templates(
      client([
        'search',
        'starter',
        '--limit',
        '101',
        ...(json ? ['--json'] : []),
      ])
    )
  ).toBe(0);
  if (json) {
    expect(JSON.parse(mocks.write.mock.calls[0][0])).toMatchObject({
      warnings: [warning],
    });
    expect(mocks.stderr).not.toHaveBeenCalled();
  } else {
    expect(output.warning).toHaveBeenCalledWith(warning.message);
    expect(mocks.write.mock.calls.flat().join('')).not.toContain(
      warning.message
    );
  }
});

it.each([
  false,
  true,
])('uses the shared operational exit code for invalid config (json=%s)', async json => {
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError('invalid_config', 'Check the deployment config.')
  );
  expect(
    await templates(client(['deploy', 'starter', ...(json ? ['--json'] : [])]))
  ).toBe(1);
  if (json)
    expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
      reason: 'invalid_config',
    });
});

it.each([
  {
    reason: 'timeout' as const,
    message: 'Deployment is still building. Resume to continue waiting.',
    actionRequired: true,
    pending: undefined,
  },
  {
    reason: 'connect_setup_required' as const,
    message: 'Enable connector triggers before resuming.',
    actionRequired: true,
    pending: undefined,
  },
  {
    reason: 'unknown_outcome' as const,
    message:
      'Inspect the pending operation and reconcile its result before resuming.',
    actionRequired: true,
    pending: 'repository',
  },
])('prints a copyable resume command for $reason with safe original context', async ({
  reason,
  message,
  actionRequired,
  pending,
}) => {
  const runId = 'a502c067-49d1-4a7c-ae76-b5e7332d880a';
  const cwd = join(tmpdir(), 'template workspace');
  const invocationCwd = join(tmpdir(), 'launch directory');
  const invocation = client([
    'deploy',
    'starter',
    '--scope',
    'acme',
    '--config',
    "settings/user's inputs.json",
    '--global-config',
    'cli state',
    '--local-config',
    'custom vercel.json',
    '--yes',
    '--token',
    'private-token',
  ]);
  Object.defineProperty(invocation, 'cwd', {
    value: cwd,
  });
  Object.defineProperty(invocation, 'invocationCwd', {
    value: invocationCwd,
  });
  invocation.config = { currentTeam: 'team_acme' } as Client['config'];
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError(reason, message, actionRequired, {
      runId,
      teamId: 'team_acme',
      pending,
      receipts: { repository: { id: 'repo-123' } },
    })
  );
  expect(await templates(invocation)).toBe(1);
  const stderr = stripAnsi(mocks.stderr.mock.calls.flat().join(''));
  expect(stderr).toContain(message);
  expect(stderr).toContain(
    `vercel templates deploy starter --resume ${runId} --scope team_acme --cwd '${cwd}'`
  );
  expect(stderr).toContain(
    `--config '${join(cwd, 'settings', 'user')}'\\''s inputs.json'`
  );
  expect(stderr).toContain(
    `--global-config '${join(invocationCwd, 'cli state')}'`
  );
  expect(stderr).toContain(
    `--local-config '${join(invocationCwd, 'custom vercel.json')}' --yes`
  );
  expect(stderr).not.toContain('private-token');
  expect(stderr).not.toContain('--token');
  expect(mocks.write).not.toHaveBeenCalled();
  if (actionRequired)
    expect(stderr.indexOf(message)).toBeLessThan(
      stderr.indexOf('vercel templates deploy')
    );
});

it('includes structured resume argv with prerequisites after an action-required exit', async () => {
  const runId = 'a502c067-49d1-4a7c-ae76-b5e7332d880a';
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError(
      'connect_setup_required',
      'Complete connector authorization before resuming.',
      true,
      {
        runId,
        teamId: 'team_acme',
        receipts: { 'connect-create:chat': { id: 'scl_test' } },
      }
    )
  );
  const invocation = client([
    'deploy',
    'starter',
    '--format',
    'JSON',
    '-t',
    'private-token',
  ]);
  expect(await templates(invocation)).toBe(1);
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.stderr).toHaveBeenCalledOnce();
  const result = JSON.parse(mocks.stderr.mock.calls[0][0]);
  expect(result.next).toEqual([
    {
      command: `vercel templates deploy starter --resume ${runId} --scope team_acme --json`,
      argv: [
        'vercel',
        'templates',
        'deploy',
        'starter',
        '--resume',
        runId,
        '--scope',
        'team_acme',
        '--json',
      ],
      when: 'After completing the setup or recovery steps described above',
    },
  ]);
  expect(JSON.stringify(result)).not.toContain('private-token');
});

it('records command outcomes and stages without misclassifying them as options or capturing input values', async () => {
  const invocation = client([
    'deploy',
    'private-template',
    '--repo',
    'private-owner/private-repo',
    '--config',
    'private-config.json',
    '--resume',
    'private-run-id',
    '--json',
  ]);
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError('connect_setup_required', 'Complete setup.', true, {
      stage: 'connector-setup',
    })
  );
  expect(await templates(invocation)).toBe(1);
  const events = invocation.telemetryEventStore.readonlyEvents;
  expect(events).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ key: 'subcommand:deploy', value: 'deploy' }),
      expect.objectContaining({ key: 'option:resume', value: '[REDACTED]' }),
      expect.objectContaining({
        key: 'output:outcome',
        value: 'connect_setup_required',
      }),
      expect.objectContaining({
        key: 'output:stage',
        value: 'connector-setup',
      }),
    ])
  );
  expect(
    events.some(event => ['option:outcome', 'option:stage'].includes(event.key))
  ).toBe(false);
  expect(JSON.stringify(events)).not.toContain('private-');
});

it('preserves explicit interaction mode and valid dotted template identifiers when resuming', async () => {
  const runId = 'a502c067-49d1-4a7c-ae76-b5e7332d880a';
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError('timeout', 'Resume to continue waiting.', true, { runId })
  );
  expect(
    await templates(client(['deploy', 'starter.v2', '--non-interactive=false']))
  ).toBe(1);
  const stderr = stripAnsi(mocks.stderr.mock.calls.flat().join(''));
  expect(stderr).toContain(
    `vercel templates deploy starter.v2 --resume ${runId} '--non-interactive=false'`
  );
  expect(stderr).toContain('To continue waiting');
});

it.each([
  ['PromptCanceledError', () => new PromptCanceledError()],
  [
    'a force-closed prompt',
    () => new Error('User force closed the prompt with 0 null'),
  ],
])('reports a prompt canceled with %s as canceled with exit code 130', async (_, error) => {
  mocks.deploy.mockRejectedValueOnce(error());
  const invocation = client(['deploy', 'starter']);
  expect(await templates(invocation)).toBe(130);
  const stderr = stripAnsi(mocks.stderr.mock.calls.flat().join(''));
  // No glyph; the indent depends on the presentation (plain output drops it).
  expect(stderr.split('\n').map(line => line.trim())).toEqual([
    'Canceled.',
    'Nothing was changed.',
    '',
  ]);
  expect(stderr).not.toMatch(/[✗✓!>]/);
  expect(output.fatal).not.toHaveBeenCalled();
  expect(stderr).not.toContain('Failed to complete the templates command.');
  expect(mocks.write).not.toHaveBeenCalled();
  expect(
    invocation.telemetryEventStore.readonlyEvents.some(
      event =>
        event.key === 'output:outcome' && event.value === 'internal_error'
    )
  ).toBe(false);
});

it('writes a canceled JSON failure with exit code 130 if a prompt is canceled in JSON mode', async () => {
  mocks.deploy.mockRejectedValueOnce(new PromptCanceledError());
  expect(await templates(client(['deploy', 'starter', '--json']))).toBe(130);
  expect(mocks.write).not.toHaveBeenCalled();
  expect(mocks.stderr).toHaveBeenCalledOnce();
  expect(JSON.parse(mocks.stderr.mock.calls[0][0])).toMatchObject({
    status: 'error',
    reason: 'canceled',
    message: 'Canceled. Nothing was changed.',
  });
});

it('strips terminal controls from remote catalog text while keeping real line breaks', async () => {
  mocks.search.mockResolvedValueOnce({
    templates: [
      {
        ...template,
        name: 'Star\u001b[31mter\u202e',
        description: 'Line one\nLine two\u200b',
        deployment: { eligible: false, reasons: ['Needs\u0007 a plan.'] },
      },
    ],
    page: 0,
    limit: 20,
    hasMore: false,
  });
  expect(await templates(client(['search', 'starter']))).toBe(0);
  expect(mocks.write.mock.calls.map(([text]) => text).join('')).toBe(
    'Slug\tName\tFramework\tDeployable\nstarter\tStarter\tNext.js\tNo\n'
  );
  mocks.write.mockClear();
  mocks.get.mockResolvedValueOnce({
    ...template,
    description: 'A\u001b[2Jstarter',
    deployment: { eligible: false, reasons: ['First.', 'Second\u202e.'] },
    overview: '# Overview\r\n\nUses \u001b[1mbold\u001b[0m text.\u200b',
  });
  expect(await templates(client(['inspect', 'starter']))).toBe(0);
  const stdout = stripAnsi(
    mocks.write.mock.calls.map(([text]) => text).join('')
  );
  expect(stdout).toContain('  Starter\n  Astarter\n');
  expect(stdout).toContain(
    '                  First.\n                  Second.\n'
  );
  // The README is only in --json.
  expect(stdout).not.toContain('Overview');
  expect(mocks.write.mock.calls.map(([text]) => text).join('')).not.toMatch(
    /[\u200b\u202e\r]/
  );
  expect(stdout).not.toContain('[2J');
});

it('prints connector candidates and a reconcile example for an unknown connector outcome', async () => {
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError(
      'unknown_outcome',
      'Connect may have created this connector after the CLI stopped waiting.',
      true,
      {
        runId: 'a502c067-49d1-4a7c-ae76-b5e7332d880a',
        operation: 'connect-create:events',
        candidates: [
          {
            id: 'scl_1',
            uid: 'slack/\u001b[31msite',
            createdAt: Date.parse('2026-11-07T10:00:00Z'),
          },
        ],
      }
    )
  );
  expect(await templates(client(['deploy', 'starter']))).toBe(1);
  const printed = [
    ...vi.mocked(output.print).mock.calls,
    ...vi.mocked(output.log).mock.calls,
  ]
    .map(([line]) => String(line))
    .join('\n');
  expect(printed).toContain('Candidate');
  expect(printed).toContain(
    'slack/site (scl_1), created 2026-11-07T10:00:00.000Z'
  );
  expect(printed).not.toContain('\u001b');
  expect(printed).toContain(
    '"reconcile":{"operation":"connect-create:events","receipt":{"id":"<ID>"}}'
  );
});

it.each([
  [
    'a connector the setup created',
    { connectorId: 'scl_real' },
    '"reconcile":{"operation":"connect-create:events","receipt":{"id":"scl_real"}}',
  ],
  ['a setup still running', { inProgress: true }, undefined],
])('does not suggest nothingCreated for %s', async (_case, data, expected) => {
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError('unknown_outcome', 'Cannot retry this setup.', true, {
      runId: 'a502c067-49d1-4a7c-ae76-b5e7332d880a',
      operation: 'connect-create:events',
      startedAt: 1,
      ...data,
    })
  );
  expect(await templates(client(['deploy', 'starter']))).toBe(1);
  const printed = vi
    .mocked(output.print)
    .mock.calls.map(([line]) => String(line))
    .join('\n');
  expect(printed).not.toContain('nothingCreated');
  if (expected) expect(printed).toContain(expected);
  expect(output.log).not.toHaveBeenCalled();
});

it('suggests an interactive resume when recovery needs a browser', async () => {
  const runId = 'a502c067-49d1-4a7c-ae76-b5e7332d880a';
  mocks.deploy.mockRejectedValueOnce(
    new TemplateError(
      'connect_setup_required',
      'Setting up this connector again needs a browser.',
      true,
      {
        runId,
        key: 'events',
        operation: 'connect-create:events',
        interactiveResume: true,
      }
    )
  );
  expect(
    await templates(
      client(
        ['deploy', 'starter', '--non-interactive', '--json', '--yes'],
        true
      )
    )
  ).toBe(1);
  const document = JSON.parse(mocks.stderr.mock.calls.at(-1)![0]);
  expect(document.next[0].when).toBe(
    'In an interactive terminal, to set the connector up again'
  );
  expect(document.next[0].argv).toContain('--resume');
  expect(document.next[0].argv).not.toContain('--non-interactive');
  expect(document.next[0].argv).not.toContain('--json');
});
