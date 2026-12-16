import stripAnsi from 'strip-ansi';
import { beforeEach, describe, expect, it } from 'vitest';
import { client } from '../../../mocks/client';
import { useTeam } from '../../../mocks/team';
import { useUser } from '../../../mocks/user';
import aiGateway from '../../../../src/commands/ai-gateway';
import { privateInferenceModelsUpdateSubcommand } from '../../../../src/commands/ai-gateway/command';
import { getFalseValueWarnings } from '../../../../src/util/on-off-option';
import chars from '../../../../src/util/output/chars';
import {
  readJsonError,
  readJsonResult,
} from '../../../helpers/read-json-output';

const model = {
  privateModelSlug: 'my-llama',
  privateProviderSlug: 'acme-vllm',
  apiModelId: 'meta-llama/Llama-3.3-70B',
  displayName: 'Llama',
  status: 'active',
  type: 'language',
};
const UPDATE = ['ai-gateway', 'private-inference', 'models', 'update'];
const INSPECT = 'vercel ai-gateway private-inference models inspect my-llama';
const HELP = 'vercel ai-gateway private-inference models update --help';
const PROVIDERS = 'vercel ai-gateway private-inference providers list';

let requests: Array<{ slug: unknown; body: Record<string, unknown> }>;

const STATUS: Record<string, number> = {
  private_model_not_found: 404,
  forbidden: 403,
  private_model_update_failed: 500,
};

/** Mocks the update of a model that is `stored`, and a provider that is `provider`: a status or missing. */
function usePatch(
  code = '',
  message = 'Nope',
  provider = 'active',
  stored = 'active'
) {
  client.scenario.get('/ai-gateway/private-providers/get', (req, res) => {
    const { providerSlug } = req.query;
    if (provider === 'missing') res.status(404).json({});
    else res.json({ providerSlug, status: provider });
  });
  const status = code ? (STATUS[code] ?? 400) : 200;
  client.scenario.patch('/ai-gateway/private-models', (req, res) => {
    requests.push({ slug: req.query.privateModelSlug, body: req.body });
    const error = { error: { code, message } };
    const updated = { ...model, status: stored, ...req.body };
    res.status(status).json(code ? error : updated);
  });
}

/** Runs the command; a string argument is split on spaces. */
async function run(...args: string[]) {
  const argv = args.length === 1 ? args[0].split(' ') : args;
  client.setArgv(...UPDATE, ...argv);
  const exitCode = await aiGateway(client);
  const stderr = stripAnsi(client.stderr.getFullOutput());
  return { exitCode, stderr, stdout: client.stdout.getFullOutput() };
}

describe('ai-gateway private-inference models update', () => {
  beforeEach(() => {
    useUser();
    const team = useTeam('team_acme');
    team.slug = 'acme';
    client.config.currentTeam = team.id;
    requests = [];
  });

  it('serves a model from another provider and keeps its ID', async () => {
    usePatch();
    const result = await run('my-llama --provider acme-vllm-2');

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([
      { slug: 'my-llama', body: { privateProviderSlug: 'acme-vllm-2' } },
    ]);
    expect(result.stderr).toBe(
      [
        'Fetching private provider acme-vllm-2…',
        'Updating private model my-llama…',
        '✓ Updated         private/my-llama',
        '  Provider        acme-vllm-2',
        '',
        "  Requests to private/my-llama now go to acme-vllm-2. Its model ID didn't change.",
        '',
        '  Inspect the model:',
        `    ${INSPECT}`,
        '',
      ].join('\n')
    );
    expect(result.stdout).toBe('');
  });

  it.each([
    ['active', '--no-enable', '  Status          Inactive\n'],
    ['inactive', '', '  Provider        acme-vllm-2\n'],
  ])('says nothing about requests to an off model: %s %s', async (stored, option, row) => {
    usePatch('', 'Nope', 'active', stored);
    const result = await run(
      `my-llama --provider acme-vllm-2 ${option}`.trim()
    );

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(row);
    expect(result.stderr).not.toContain('Requests to');
  });

  it('sends only the options passed and lists them in the receipt', async () => {
    usePatch();
    const result = await run(
      'my-llama --api-model meta-llama/Llama-3.3-70B-Instruct --name Llama-3.3 --type language --context-window 128000 --max-tokens 8192 --label chat --label fast --no-enable'
    );

    expect(result.exitCode).toBe(0);
    expect(requests[0].body).toEqual({
      apiModelId: 'meta-llama/Llama-3.3-70B-Instruct',
      displayName: 'Llama-3.3',
      type: 'language',
      contextWindow: 128000,
      maxTokens: 8192,
      tags: ['chat', 'fast'],
      status: 'inactive',
    });
    expect(result.stderr).toContain(
      [
        '  API Model       meta-llama/Llama-3.3-70B-Instruct',
        '  Name            Llama-3.3',
        '  Type            language',
        '  Context Window  128,000 tokens',
        '  Max Tokens      8,192 tokens',
        '  Labels          chat, fast',
        '  Status          Inactive',
      ].join('\n')
    );
    expect(result.stderr).not.toContain('Provider');
    expect(client.telemetryEventStore).toHaveTelemetryEvents([
      { key: 'subcommand:private-inference', value: 'private-inference' },
      { key: 'subcommand:models', value: 'models' },
      { key: 'subcommand:update', value: 'update' },
      { key: 'argument:slug', value: '[REDACTED]' },
      { key: 'option:api-model', value: '[REDACTED]' },
      { key: 'option:name', value: '[REDACTED]' },
      { key: 'option:type', value: 'language' },
      { key: 'option:context-window', value: '[REDACTED]' },
      { key: 'option:max-tokens', value: '[REDACTED]' },
      { key: 'option:label', value: '[REDACTED]' },
      { key: 'flag:no-enable', value: 'TRUE' },
    ]);
  });

  it('clears the description and prints the slug on a pipe', async () => {
    usePatch();
    client.stdout.isTTY = false;
    const result = await run('my-llama', '--description', '', '--enable');

    expect(result.exitCode).toBe(0);
    expect(requests[0].body).toEqual({ description: '', status: 'active' });
    expect(result.stderr).toContain(
      '  Description     None\n  Status          Active\n'
    );
    expect(result.stdout).toBe('my-llama\n');
  });

  it('takes the private/<slug> form and clears labels with --no-label', async () => {
    usePatch();
    const result = await run('private/my-llama --no-label');

    expect(result.exitCode).toBe(0);
    expect(requests).toEqual([{ slug: 'my-llama', body: { tags: [] } }]);
    expect(result.stderr).toContain('  Labels          None\n');
  });

  it('returns the updated model with --json', async () => {
    usePatch();
    expect((await run('my-llama --no-enable --json')).exitCode).toBe(0);
    const privateModel = { ...model, status: 'inactive' };
    const next = { command: INSPECT, argv: INSPECT.split(' ') };
    expect(readJsonResult(client)).toEqual({
      privateModel: { ...privateModel, gatewayModelId: 'private/my-llama' },
      outcome: 'updated',
      next: [{ ...next, when: 'Inspect the model' }],
    });
  });

  const SLUG = 'models update takes one private model slug or private/<slug>.';
  const VALUELESS = "doesn't take a value. Use --enable or --no-enable.";
  it.each([
    ['', `vercel ai-gateway private-inference ${SLUG}`],
    ['my-llama', "Can't update private model my-llama. Pass at least one"],
    ['a b --enable', `vercel ai-gateway private-inference ${SLUG}`],
    ['my/llama --enable', `vercel ai-gateway private-inference ${SLUG}`],
    ['my-llama --enable --no-enable', "Can't use --enable with --no-enable."],
    ['my-llama --label a --no-label', "Can't use --label with --no-label."],
    ['my-llama --enable=false', `--enable ${VALUELESS}`],
    ['my-llama --no-enable=true', `--no-enable ${VALUELESS}`],
  ])('rejects "%s" before any request', async (args, message) => {
    usePatch();
    const result = await run(...args.split(' ').filter(Boolean));

    expect(result.exitCode).toBe(2);
    expect(result.stderr).toContain(`${chars.fatal} ${message}`);
    expect(requests).toEqual([]);
  });

  it('leaves --enable=false to the command, not the entry point warning', () => {
    const { options } = privateInferenceModelsUpdateSubcommand;
    const args = ['--enable=false', '--no-enable=false'];
    expect(getFalseValueWarnings(args, options)).toEqual([]);
  });

  it('reports every invalid value at once', async () => {
    usePatch();
    const result = await run(
      'my-llama --provider bad! --type Chat --context-window 0'
    );

    expect(result.exitCode).toBe(2);
    expect(requests).toEqual([]);
    expect(result.stderr).toBe(
      [
        `${chars.fatal} Can't update private model my-llama. 3 inputs are invalid.`,
        '  --provider        Use 1 to 64 letters, numbers, periods, underscores, or hyphens.',
        '  --type            Use lowercase letters, numbers, and hyphens, such as language or embedding.',
        '  --context-window  Use a positive whole number of tokens.',
        '',
        '  See all options:',
        `    ${HELP}`,
        '',
      ].join('\n')
    );
  });

  it('lists the invalid values in the JSON error', async () => {
    usePatch();
    expect((await run('my-llama', '--name', '', '--json')).exitCode).toBe(2);
    const issue = { field: 'name', message: 'Use 1 to 100 characters.' };
    expect(readJsonError(client)).toMatchObject({
      status: 'error',
      reason: 'invalid_arguments',
      message: "Can't update private model my-llama. 1 input is invalid.",
      next: [{ command: HELP }],
      data: { issues: [{ ...issue, reason: 'invalid_arguments' }] },
    });
  });

  it.each([
    {
      code: 'private_model_not_found',
      reason: 'not_found',
      message: "Couldn't find private model my-llama in acme.",
      next: 'vercel ai-gateway private-inference models list',
    },
    {
      code: 'invalid_private_model_type',
      reason: 'conflict',
      message:
        "Can't update private model my-llama. The connection type of acme-vllm-2 serves language models only.",
      next: 'vercel ai-gateway private-inference models update my-llama --provider acme-vllm-2 --type language',
      data: { remoteMessage: 'Nope' },
    },
    {
      code: 'invalid_request',
      reason: 'invalid_arguments',
      message:
        "Couldn't update private model my-llama. The API rejected a value.",
      next: HELP,
      data: { remoteMessage: 'Nope' },
    },
    {
      code: 'forbidden',
      reason: 'permission_denied',
      message: "Your role on acme can't update private models.",
    },
    {
      code: 'private_model_update_failed',
      reason: 'unknown_outcome',
      message:
        "Can't confirm whether private model my-llama was updated. The API didn't respond.",
      next: INSPECT,
      retryable: false,
      data: { remote: 'unknown' },
    },
  ])('maps $code', async ({ code, next, ...want }) => {
    usePatch(code);
    const result = await run('my-llama --provider acme-vllm-2 --json');

    expect(result.exitCode).toBe(want.reason === 'invalid_arguments' ? 2 : 1);
    const error = readJsonError(client);
    expect(error).toMatchObject({ status: 'error', ...want });
    expect(error.next?.[0]?.command).toBe(next);
  });

  it('sends a model type the CLI does not know to the API', async () => {
    usePatch();
    const result = await run('my-llama --type extraction');

    expect(result.exitCode).toBe(0);
    expect(requests[0].body).toEqual({ type: 'extraction' });
    expect(result.stderr).toContain('  Type            extraction\n');
  });

  const REJECTED = "Invalid enum value. Expected 'language', received 'chat'";
  it('names --type when the API rejects the model type', async () => {
    usePatch('invalid_request', REJECTED);
    const result = await run('my-llama --type chat');

    expect(result.exitCode).toBe(2);
    expect(requests[0].body).toEqual({ type: 'chat' });
    expect(result.stderr).toBe(
      [
        'Updating private model my-llama…',
        `${chars.fatal} Can't update private model my-llama. 1 input is invalid.`,
        '  --type          Use a model type the API accepts, such as language, embedding, image, reranking, video, speech, transcription, realtime, evaluation, decision.',
        `  Vercel API      ${REJECTED} (400)`,
        '',
        '  See all options:',
        `    ${HELP}`,
        '',
      ].join('\n')
    );
  });

  it('lists the rejected --type in the JSON error', async () => {
    usePatch('invalid_request', REJECTED);

    expect((await run('my-llama --type chat --json')).exitCode).toBe(2);
    expect(readJsonError(client)).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't update private model my-llama. 1 input is invalid.",
      next: [{ command: HELP }],
      data: {
        httpStatus: 400,
        remoteMessage: REJECTED,
        issues: [{ field: 'type', reason: 'invalid_arguments' }],
      },
    });
  });

  const UPDATE_PROVIDER =
    'vercel ai-gateway private-inference providers update';
  it.each([
    [
      'missing',
      'not_found',
      "Couldn't find private provider acme-vllm-2 in acme.",
      [
        PROVIDERS,
        'vercel ai-gateway private-inference providers create acme-vllm-2 --base-url <URL>',
      ],
    ],
    [
      'inactive',
      'conflict',
      "Can't update private model my-llama. Private provider acme-vllm-2 is turned off.",
      [`${UPDATE_PROVIDER} acme-vllm-2 --enable`],
    ],
  ])('checks a %s provider before the update', async (status, reason, message, next) => {
    usePatch('', 'Nope', status);

    const result = await run('my-llama --provider acme-vllm-2 --json');
    expect(result.exitCode).toBe(1);
    expect(requests).toEqual([]);
    expect(readJsonError(client)).toMatchObject({
      reason,
      message,
      next: next.map(command => ({ command })),
    });
  });

  it.each([
    ['--provider acme-vllm-2', 'Private provider acme-vllm-2', 'acme-vllm-2'],
    ['--type embedding', 'Its provider', '<PROVIDER>'],
  ])('says a refused provider may be missing or off: %s', async (option, named, slug) => {
    usePatch('invalid_private_provider');

    expect((await run(`my-llama ${option} --json`)).exitCode).toBe(1);
    expect(requests).toHaveLength(1);
    expect(readJsonError(client)).toMatchObject({
      reason: 'conflict',
      message: `Can't update private model my-llama. ${named} doesn't exist or is turned off.`,
      next: [
        { command: PROVIDERS },
        { command: `${UPDATE_PROVIDER} ${slug} --enable` },
      ],
    });
  });

  it('updates capabilities with deduplicated --capability flags including future API values', async () => {
    usePatch();

    const updated = await run(
      'my-llama --capability tool-use --capability future-capability --capability tool-use'
    );
    expect(updated.exitCode).toBe(0);
    expect(requests).toEqual([
      {
        slug: 'my-llama',
        body: { capabilities: ['tool-use', 'future-capability'] },
      },
    ]);
    expect(updated.stderr).toContain(
      '  Capabilities    tool-use, future-capability\n'
    );
  });

  it('clears capabilities with --no-capability', async () => {
    usePatch();

    const cleared = await run('my-llama --no-capability');
    expect(cleared.exitCode).toBe(0);
    expect(requests).toEqual([
      { slug: 'my-llama', body: { capabilities: [] } },
    ]);
    expect(cleared.stderr).toContain('  Capabilities    None\n');
  });

  it('rejects --capability combined with --no-capability', async () => {
    usePatch();

    const conflict = await run(
      'my-llama --capability tool-use --no-capability'
    );
    expect(conflict.exitCode).toBe(2);
    expect(requests).toEqual([]);
    expect(conflict.stderr).toContain(
      "Can't use --capability with --no-capability."
    );
  });

  it('rejects malformed --capability values locally', async () => {
    usePatch();

    const invalid = await run('my-llama --capability Tool_Use --json');
    expect(invalid.exitCode).toBe(2);
    expect(requests).toEqual([]);
    expect(readJsonError(client)).toMatchObject({
      reason: 'invalid_arguments',
      data: { issues: [{ field: 'capability' }] },
    });
  });

  it('reports --capability when the API refuses an unknown capability', async () => {
    usePatch('invalid_request', 'Invalid capability');

    const invalid = await run('my-llama --capability tool-calling --json');
    expect(invalid.exitCode).toBe(2);
    expect(requests).toEqual([
      { slug: 'my-llama', body: { capabilities: ['tool-calling'] } },
    ]);
    expect(readJsonError(client)).toMatchObject({
      reason: 'invalid_arguments',
      message: "Can't update private model my-llama. 1 input is invalid.",
      data: { issues: [{ field: 'capability' }] },
    });
  });
});
