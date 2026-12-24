import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { client } from '../../../mocks/client';
import { useUser } from '../../../mocks/user';
import { useTeam } from '../../../mocks/team';
import aiGateway from '../../../../src/commands/ai-gateway';
import chars from '../../../../src/util/output/chars';
import { printCommandHelp } from '../../../../src/commands/print-command-help';

const upstream = [
  { id: 'meta/llama-70b', displayName: 'Llama 70B', contextWindow: 131072 },
  { id: 'qwen/qwen-72b', ownedBy: 'qwen' },
  { id: 'qwen/coder', displayName: 'Coder LLAMA-compatible' },
];
const privateModels = [
  {
    privateModelSlug: 'llama',
    privateProviderSlug: 'p1',
    apiModelId: 'meta/llama-70b',
  },
  {
    privateModelSlug: 'qwen',
    privateProviderSlug: 'p2',
    apiModelId: 'qwen/qwen-72b',
  },
];
let bodies: unknown[] = [];

function setup(
  body: unknown = { models: upstream, truncated: false },
  status = 200
) {
  useUser();
  const team = useTeam('team_acme');
  team.slug = 'acme';
  client.config.currentTeam = team.id;
  client.scenario.post(
    '/ai-gateway/private-providers/upstream-models',
    (req, res) => {
      bodies.push(req.body);
      res.status(status).json(body);
    }
  );
  client.scenario.get('/ai-gateway/private-models', (_req, res) => {
    res.json({ privateModels });
  });
}

const PATH = ['ai-gateway', 'private-inference', 'providers', 'discover'];

function run(...args: string[]) {
  client.setArgv(...PATH, ...args);
  return aiGateway(client);
}

describe('ai-gateway private-inference providers discover', () => {
  beforeEach(() => {
    bodies = [];
    vi.stubEnv('CI', '');
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('lists the models and marks the ones the provider already serves', async () => {
    setup();

    expect(await run('p1')).toBe(0);

    expect(bodies).toEqual([{ providerSlug: 'p1' }]);
    const stdout = stripAnsi(client.stdout.getFullOutput());
    expect(stdout).toMatch(/API Model +Name +Context Window +Added As\n/);
    expect(stdout).toMatch(
      /meta\/llama-70b +Llama 70B +131,072 +private\/llama\n/
    );
    // Added for another provider doesn't count.
    expect(stdout).toMatch(/qwen\/qwen-72b +- +- +-\n/);
    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`
  Add one of these models:
    vercel ai-gateway private-inference models create --provider p1 --api-model <MODEL>

  Or pick several from a list:
    vercel ai-gateway private-inference models create --provider p1
`);
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:discover', value: 'discover' },
      { key: 'argument:slug', value: '[REDACTED]' },
    ]);
  });

  it('filters by ID or name, ignoring case, and warns about a truncated list', async () => {
    setup({ models: upstream, truncated: true });
    client.nonInteractive = true;
    client.stdout.isTTY = false;

    expect(await run('p1', '-q', 'Llama')).toBe(0);

    expect(client.stdout.getFullOutput()).toBe(`\
API Model\tName\tContext Window\tAdded As
meta/llama-70b\tLlama 70B\t131,072\tprivate/llama
qwen/coder\tCoder LLAMA-compatible\t-\t-
`);
    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain(
      '! Private provider p1 lists more than 1,000 models. Only the first 1,000 are shown.'
    );
    // A run that can't prompt isn't offered the picker.
    expect(stderr).not.toContain('pick several');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:providers', value: 'providers' },
      { key: 'subcommand:discover', value: 'discover' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:query', value: '[REDACTED]' },
    ]);
  });

  it.each([
    [
      ['-q', 'mistral'],
      'No models match this filter. Remove --query to see all models.',
    ],
    [[], "Private provider p1 didn't list any models."],
  ])('explains an empty result for %j', async (args, message) => {
    setup(args.length ? undefined : { models: [], truncated: false });

    expect(await run('p1', ...args)).toBe(0);

    expect(client.stderr.getFullOutput()).toContain(`  ${message}\n`);
  });

  it('warns about a truncated list when the filter matches nothing', async () => {
    setup({ models: upstream, truncated: true });

    expect(await run('p1', '-q', 'mistral')).toBe(0);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`\
  No models match this filter. Remove --query to see all models.
! Private provider p1 lists more than 1,000 models. Only the first 1,000 are shown.
`);
  });

  it.each([
    [
      'stdin is piped',
      () => {
        client.stdin.isTTY = false;
      },
    ],
    [
      'CI is set',
      () => {
        vi.stubEnv('CI', '1');
      },
    ],
  ])("doesn't offer the picker when %s", async (_, arrange) => {
    setup();
    arrange();

    expect(await run('p1')).toBe(0);

    const stderr = stripAnsi(client.stderr.getFullOutput());
    expect(stderr).toContain('Add one of these models:');
    expect(stderr).not.toContain('pick several');
  });

  it('writes the models with added flags as JSON', async () => {
    setup();

    expect(await run('p1', '--json')).toBe(0);

    expect(client.stderr.getFullOutput()).toBe('');
    const result = JSON.parse(client.stdout.getFullOutput());
    expect(result).toMatchObject({
      providerSlug: 'p1',
      models: [
        { ...upstream[0], added: true, privateModelSlug: 'llama' },
        { ...upstream[1], added: false },
        { ...upstream[2], added: false },
      ],
      truncated: false,
      next: [
        {
          command:
            'vercel ai-gateway private-inference models create --provider p1 --api-model <MODEL>',
          when: 'Replace <MODEL> with the id of a model that is not added',
        },
      ],
    });
    expect(result.models[1]).not.toHaveProperty('privateModelSlug');
  });

  it('maps each failure of discovery to its own copy, reason, and recovery', async () => {
    const outcomes = [];
    for (const [status, code] of [
      [404, 'private_provider_not_found'],
      [409, 'private_provider_inactive'],
      [502, 'upstream_unauthorized'],
      [502, 'upstream_not_supported'],
      [504, 'upstream_timeout'],
      [502, 'upstream_unreachable'],
      [502, 'upstream_error'],
      [502, 'upstream_invalid_response'],
      [403, 'forbidden'],
    ] as const) {
      client.reset();
      setup({ error: { code, message: 'The API wording' } }, status);
      expect(await run('p1', '--json')).toBe(1);
      const error = JSON.parse(client.stderr.getFullOutput());
      expect(error.data).toEqual({
        httpStatus: status,
        code,
        ...(code === 'forbidden' && {
          recovery:
            'Ask a team owner to run it, or for a role that can update private providers, such as Member.',
        }),
      });
      const next = (error.next ?? []).map((step: { command: string }) =>
        step.command.replace('vercel ai-gateway private-inference ', '')
      );
      outcomes.push(
        `${code} ${error.reason}: ${error.message} | ${next.join(' | ')}`
      );
    }
    expect(outcomes.join('\n')).toBe(`\
private_provider_not_found not_found: Couldn't find private provider p1 in acme. | providers list
private_provider_inactive conflict: Can't discover models for private provider p1. It's inactive. | providers update p1 --enable
upstream_unauthorized conflict: Can't discover models for private provider p1. The provider rejected its API key. | providers update p1 --api-key -
upstream_not_supported conflict: Can't discover models for private provider p1. Its endpoint doesn't list models. | models create --provider p1 --api-model <MODEL>
upstream_timeout network_error: Couldn't reach private provider p1. It took too long to respond. | providers discover p1 | providers inspect p1
upstream_unreachable network_error: Couldn't reach private provider p1. AI Gateway couldn't connect to its base URL. | providers discover p1 | providers inspect p1
upstream_error api_error: Failed to discover models for private provider p1. It returned an error. | providers discover p1 | models create --provider p1 --api-model <MODEL>
upstream_invalid_response api_error: Failed to discover models for private provider p1. AI Gateway couldn't read its model list. | providers inspect p1 | models create --provider p1 --api-model <MODEL>
forbidden permission_denied: Can't discover models for private provider p1. Discovery needs permission to update private providers, which developers don't have. | `);
  });

  it('prints a failure with its recovery commands', async () => {
    setup({ error: { code: 'upstream_timeout' } }, 504);

    expect(await run('p1')).toBe(1);

    expect(stripAnsi(client.stderr.getFullOutput())).toContain(`\
${chars.fatal} Couldn't reach private provider p1. It took too long to respond.

  Run it again:
    vercel ai-gateway private-inference providers discover p1

  Or check its base URL:
    vercel ai-gateway private-inference providers inspect p1
`);
  });

  it('tells a developer who can run discovery', async () => {
    setup({ error: { code: 'forbidden' } }, 403);

    expect(await run('p1')).toBe(1);

    expect(client.stderr.getFullOutput()).toContain(
      '\n  Ask a team owner to run it, or for a role that can update private providers, such as Member.\n'
    );
  });

  it.each([
    [[], 'missing_arguments'],
    [['bad slug'], 'invalid_arguments'],
    [['p1', '--query', ' '], 'invalid_arguments'],
  ])('rejects %j before any request', async (args, reason) => {
    setup();

    expect(await run(...args, '--json')).toBe(2);

    expect(JSON.parse(client.stderr.getFullOutput()).reason).toBe(reason);
    expect(bodies).toEqual([]);
  });

  it('answers --help from the metadata', () => {
    const path = ['private-inference', 'providers', 'discover', '--help'];
    expect(printCommandHelp(client, 'ai-gateway', path)).toBe(0);
    expect(stripAnsi(client.stdout.getFullOutput())).toContain(
      '-q, --query <TEXT>'
    );
  });
});
