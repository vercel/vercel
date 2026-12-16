import { createHelpTheme, type HelpTheme } from '../../util/output/help-theme';
import {
  helpHeading,
  helpColumns,
  helpRows,
  helpSyntaxWidth,
  wrapHelpText,
} from '../../util/output/help-format';
import output from '../../output-manager';
import { remoteText } from '../../util/output/remote-text';
import type Client from '../../util/client';
import { isJSONObject } from '../../util/client';
import {
  describeTriggerInput,
  MAX_TRIGGER_INPUT_BYTES,
  TRIGGER_INPUT_TIMEOUT_MS,
} from '../../util/connex/trigger-input';
import type { JSONObject } from '@vercel-internals/types';
import {
  buildCommandDocumentationLines,
  buildCommandExampleLines,
  type CommandExample,
  type Command,
  type HelpOptions,
} from '../help';
import { packageName } from '../../util/pkg-name';
import { globalCommandOptions } from '../../util/arg-common';
import { connexCommand } from './command';
import {
  connexMarkdownToPlainText,
  createPathBadge,
  describeCredentialFields,
  fetchConnexServiceInfo,
  type ConnexConnectionMethod,
  type ConnexServiceInfo,
  type ConnexServiceTarget,
} from '../../util/connex/connection-methods';

const COMMAND = 'connect create';

/**
 * Prints service-specific help for `connect create <service>`: the connection
 * methods the registry publishes, what each one needs, and a runnable example
 * per method. Returns false for serviceless human help, so the caller prints
 * static help instead.
 *
 * Unknown services, missing auth, and network errors retain static help with
 * an explicit unavailable-schema result. Help never requires a working API.
 */
export async function printCreateDynamicHelp(
  client: Client,
  service: string | undefined,
  baseCommand: Command,
  printHelp: (command: Command, options?: HelpOptions) => void,
  options: { json?: boolean; connectionMethod?: string } = {}
): Promise<boolean> {
  if (!service) {
    if (options.json) {
      printJsonHelp([]);
      return true;
    }
    return false;
  }

  let serviceInfo: ConnexServiceInfo | undefined;
  const lookupOptions = {
    signal: AbortSignal.timeout(5_000),
    retry: { retries: 0 },
  };
  try {
    serviceInfo = await fetchConnexServiceInfo(client, service, {
      ...lookupOptions,
      useCurrentTeam: Boolean(client.config.currentTeam),
    });
  } catch {
    output.debug('Failed to fetch service info for dynamic help.');
    // `create` repairs an unusable team through `selectConnexTeam`; help can't,
    // because it must not prompt. The registry is provider facts — only
    // stealth gating is team-scoped, and that gate can only ever hide a
    // service — so an unscoped read still documents the service honestly.
    try {
      serviceInfo = await fetchConnexServiceInfo(client, service, {
        ...lookupOptions,
        useCurrentTeam: false,
      });
    } catch {
      output.debug('Failed to fetch service info without a team.');
    }
  }

  const allMethods = serviceInfo?.connectionMethods ?? [];
  const methods = options.connectionMethod
    ? allMethods.filter(
        method => method.connectionMethod === options.connectionMethod
      )
    : allMethods;
  if (options.json) {
    printJsonHelp(methods, serviceInfo);
    return true;
  }
  if (methods.length === 0) {
    printHelp(baseCommand);
    client.stdout.write(
      '\nService-specific trigger schema is unavailable. Check the service and connection method, and rerun help when the API is reachable.\n'
    );
    return true;
  }

  const serviceName = serviceInfo?.name ?? service;
  const targets = serviceInfo?.targets ?? [];
  const width = helpColumns(client.stdout.columns);
  const theme = createHelpTheme(client.stdout);

  // `create --help` is the command reference; `create <service> --help`
  // answers a different question, so it keeps the synopsis and description
  // and drops the flag reference rather than burying the service behind it.
  // Both option blocks render as nothing once their lists are empty.
  // Render the documentation link after the service-specific sections.
  printHelp(
    {
      ...baseCommand,
      options: [],
      disabledGlobalOptions: globalCommandOptions.map(option => option.name),
      examples: [],
    },
    { omitDocumentation: true, theme, stream: client.stdout, columns: width }
  );

  if (targets.length > 1) {
    client.stdout.write(formatTargets(serviceName, targets, width, theme));
  }
  client.stdout.write(
    formatMethods(serviceName, methods, targets, width, theme)
  );
  client.stdout.write(formatExamples(service, methods, width, theme));

  const documentationLines = buildCommandDocumentationLines(connexCommand, {
    columns: width,
    theme,
  });
  if (documentationLines) {
    client.stdout.write(`\n${documentationLines}\n`);
  }

  return true;

  function printJsonHelp(
    methods: ConnexConnectionMethod[],
    info?: ConnexServiceInfo
  ) {
    client.stdout.write(
      `${JSON.stringify(
        {
          path: ['connect', 'create'],
          summary: 'Create a new connector',
          arguments: baseCommand.arguments,
          options: [...baseCommand.options, ...globalCommandOptions].map(
            option => ({
              name: option.name,
              type:
                option.type === Boolean
                  ? 'boolean'
                  : Array.isArray(option.type)
                    ? 'array'
                    : 'string',
              ...('argument' in option ? { argument: option.argument } : {}),
              description:
                'description' in option ? option.description : undefined,
            })
          ),
          service: service ?? null,
          triggerInputConstraints: {
            maxBytes: MAX_TRIGGER_INPUT_BYTES,
            readTimeoutMs: TRIGGER_INPUT_TIMEOUT_MS,
            manualSetupRequiresInteractiveTerminal: true,
            manualSetupUnavailableWith: [
              '--json',
              '--format=json',
              'CI',
              'non-interactive mode',
              'piped stdin',
            ],
          },
          serviceSchemaStatus: methods.length ? 'available' : 'unavailable',
          ...(!methods.length
            ? {
                message: service
                  ? 'Service-specific trigger schema is unavailable. Check the service and connection method, and rerun help when the API is reachable.'
                  : 'Specify a service to discover trigger input fields.',
              }
            : {}),
          connectionMethods: methods.map(method => ({
            connectionMethod: method.connectionMethod,
            label: method.label,
            triggerInput: describeTriggerInput(method.type),
          })),
          serviceName: info?.name ?? null,
        },
        null,
        2
      )}\n`
    );
  }
}

function formatTargets(
  serviceName: string,
  targets: ConnexServiceTarget[],
  width: number,
  theme: HelpTheme
): string {
  const lines: string[] = ['', helpHeading(`${serviceName} products`, theme)];

  for (const target of targets) {
    lines.push(
      helpRows(
        [{ syntax: target.target, description: target.label }],
        width,
        theme,
        helpSyntaxWidth(targets.map(target => target.target))
      )
    );
    for (const line of describeLines(
      target.description,
      target.docsUrl,
      width
    )) {
      lines.push(line);
    }
    lines.push('');
  }

  return lines.join('\n');
}

function formatMethods(
  serviceName: string,
  methods: ConnexConnectionMethod[],
  targets: ConnexServiceTarget[],
  width: number,
  theme: HelpTheme
): string {
  const lines: string[] = [
    '',
    helpHeading(`Connection methods for ${serviceName}`, theme),
  ];

  for (const method of methods) {
    const badge = createPathBadge(method);
    lines.push(
      helpRows(
        [
          {
            syntax: method.connectionMethod,
            description: `${method.label}${badge ? ` — ${badge}` : ''}`,
          },
        ],
        width,
        theme,
        helpSyntaxWidth(methods.map(method => method.connectionMethod))
      )
    );

    for (const line of describeLines(method.description, undefined, width)) {
      lines.push(line);
    }

    const connectsTo = (method.targets ?? [])
      .map(slug => targets.find(t => t.target === slug)?.label ?? slug)
      .join(', ');
    if (connectsTo && targets.length > 1) {
      lines.push(wrapHelpText(`Connects to: ${connectsTo}`, width, '    '));
    }

    const registerUrl = method.settingsUrl ?? method.docUrl;
    if (registerUrl && method.create.manual) {
      lines.push(
        wrapHelpText(`Get credentials at ${registerUrl}`, width, '    ')
      );
    }

    for (const field of method.templateFields ?? []) {
      const detail = field.default
        ? `${field.label} (default: ${field.default})`
        : field.placeholder
          ? `${field.label} · e.g. ${field.placeholder}`
          : field.label;
      lines.push(
        helpRows(
          [
            {
              syntax: [
                { text: '--param', literal: true },
                { text: ` ${field.key}=<VALUE>` },
              ],
              description: detail,
            },
          ],
          Math.max(1, width - 2),
          theme,
          helpSyntaxWidth(
            (method.templateFields ?? []).map(
              field => `--param ${field.key}=<VALUE>`
            )
          )
        )
          .split('\n')
          .map(line => `  ${line}`)
          .join('\n')
      );
    }

    if (method.instructions) {
      lines.push(
        wrapHelpText(
          connexMarkdownToPlainText(method.instructions),
          width,
          '    '
        )
      );
    }

    const credentials = method.create.manual
      ? describeCredentialFields(method)
      : undefined;
    if (credentials) {
      // A method offering both paths takes credentials only if you opt out of
      // the automatic one, so don't present --data as its requirement.
      const prefix =
        method.create.managed === true ? 'Or bring your own: --data' : '--data';
      lines.push(wrapHelpText(`${prefix} with ${credentials}`, width, '    '));
    }

    const contract = describeTriggerInput(method.type);
    const triggerLine = (text: string) =>
      lines.push(wrapHelpText(text, width, '    '));
    if (contract.status === 'available') {
      triggerLine('Trigger input (--triggers --trigger-input @triggers.json):');
      triggerLine(
        'Input is limited to 1 MiB. File and stdin reads must finish within 30 seconds.'
      );
      describeTriggerFields(contract.schema).forEach(triggerLine);
      triggerLine(
        'Required fields inside an optional object are required only when that object is provided.'
      );
      if (
        method.type.triggerRegistrationSupported &&
        !method.type.triggerRegistrationRequired
      ) {
        triggerLine(
          'Omit registration for manual setup; include registration (even {}) to request automatic setup.'
        );
      }
      if (!method.type.triggerRegistrationRequired)
        triggerLine(
          'Manual setup still requires interactive confirmation. Complete --trigger-input does not enable manual webhook setup in JSON, CI, or non-interactive mode. Use a terminal and files for inputs; piped stdin cannot be used for manual setup.'
        );
      triggerLine(
        'Example triggers.json (replace placeholders; never put secrets inline):'
      );
      lines.push(
        ...JSON.stringify(contract.example, null, 2)
          .split('\n')
          .map(line => `    ${remoteText(line)}`)
      );
    } else {
      triggerLine(
        contract.status === 'unsupported'
          ? 'Triggers are not supported by this connection method.'
          : 'Trigger input schema is unavailable. Rerun help when the API is reachable.'
      );
    }

    lines.push('');
  }

  return lines.join('\n');
}

function formatExamples(
  service: string,
  methods: ConnexConnectionMethod[],
  columns: number,
  theme: HelpTheme
): string {
  const examples: CommandExample[] = [];

  for (const method of methods) {
    const parts = [
      packageName,
      COMMAND,
      exampleIdentifier(service, 'SERVICE'),
      '--connection-method',
      exampleIdentifier(method.connectionMethod, 'METHOD'),
    ];
    for (const field of method.templateFields ?? []) {
      parts.push(
        '--param',
        `${exampleIdentifier(field.key, 'KEY')}=${exampleIdentifier(field.default, 'VALUE')}`
      );
    }
    parts.push(
      '--name',
      `${exampleIdentifier(service, 'SERVICE')}-${exampleIdentifier(method.connectionMethod, 'METHOD')}`
    );

    const managedOnly = method.create.managed === true;
    if (!managedOnly && method.create.manual) {
      parts.push('--data', '"@<CREDENTIALS_FILE>"');
    }

    examples.push({
      name: `Connect with ${remoteText(method.label)}`,
      placeholders: [
        ...new Set(
          parts.flatMap(
            part =>
              part.match(/<(?:SERVICE|METHOD|KEY|VALUE|CREDENTIALS_FILE)>/g) ??
              []
          )
        ),
      ],
      value: parts.join(' '),
    });
  }
  examples.push({
    name: 'Show all command options',
    value: `${packageName} ${COMMAND} --help`,
  });
  return `\n${buildCommandExampleLines({ examples }, columns, theme)}\n`;
}

function describeLines(
  description: string | undefined,
  docsUrl: string | undefined,
  width: number
): string[] {
  const lines: string[] = [];
  if (description) {
    lines.push(wrapHelpText(description, width, '    '));
  }
  if (docsUrl) {
    lines.push(wrapHelpText(`Docs: ${docsUrl}`, width, '    '));
  }
  return lines;
}

function exampleIdentifier(
  value: string | undefined,
  placeholder: string
): string {
  return value && /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value)
    ? value
    : `<${placeholder}>`;
}

function describeTriggerFields(
  schema: JSONObject,
  prefix = '',
  depth = 0
): string[] {
  if (depth > 8 || !isJSONObject(schema.properties)) return [];
  const required = Array.isArray(schema.required) ? schema.required : [];
  return Object.entries(schema.properties).flatMap(([key, field]) => {
    if (!isJSONObject(field) || field.readOnly === true) return [];
    const path = prefix ? `${prefix}.${remoteText(key)}` : remoteText(key);
    const type =
      typeof field.type === 'string' ? remoteText(field.type) : 'value';
    const lines = [
      `${path}: ${type}, ${required.includes(key) ? 'required' : 'optional'}${field.encrypted === true ? ', secret' : ''}`,
    ];
    const description = triggerDescription(field.description);
    if (description)
      lines.push(`  ${remoteText(connexMarkdownToPlainText(description))}`);
    const choices = Array.isArray(field.enum)
      ? field.enum
      : Array.isArray(field.options)
        ? field.options.flatMap(option =>
            isJSONObject(option) ? [option.value] : []
          )
        : [];
    if (field.encrypted !== true && choices.length)
      lines.push(`  Choices: ${remoteText(JSON.stringify(choices))}`);
    return [...lines, ...describeTriggerFields(field, path, depth + 1)];
  });
}

function triggerDescription(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  let metadata: unknown;
  try {
    metadata = JSON.parse(value);
  } catch {
    // Plain descriptions are also part of the API contract.
    return value;
  }
  if (!isJSONObject(metadata)) return value;
  return [metadata.description, metadata.triggerUrlInstructions]
    .filter((text): text is string => typeof text === 'string')
    .join(' ');
}
