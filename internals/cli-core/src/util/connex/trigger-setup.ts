import Ajv from 'ajv';
import chalk from 'chalk';
import { setTimeout as delay } from 'node:timers/promises';
import type { JSONObject, JSONValue } from '@vercel-internals/types';
import type Client from '../client';
import { isJSONObject } from '../client';
import { canPromptOnTerminal } from '../can-prompt';
import { isPromptCanceledError } from '../input/prompt-cancellation';
import { CHECKBOX_INSTRUCTIONS } from '../input/checkbox-instructions';
import { remoteText } from '../output/remote-text';
import output from '../../output-manager';
import { printError } from '../error';
import {
  describeTriggerInput,
  validateTriggerInput,
  triggerInputHelpCommand,
  type TriggerInput,
} from './trigger-input';
import {
  connexMarkdownToPlainText,
  fetchConnexServiceInfo,
  type ConnexServiceTypeInfo,
} from './connection-methods';

// API messages can contain transformed credentials that cannot be reliably
// redacted. Only expose controlled messages and allowlisted diagnostics.
const safeCodes = new Set([
  'bad_request',
  'conflict',
  'forbidden',
  'unauthorized',
  'not_authorized',
  'not_found',
  'unprocessable_entity',
  'creation_failed',
  'internal_error',
]);

export function printTriggerSetupError(
  client: Client,
  error: unknown,
  json: boolean,
  operation: 'create' | 'update' = 'create'
): void {
  const source =
    error !== null && typeof error === 'object'
      ? (error as Record<string, unknown>)
      : {};
  const status =
    typeof source.status === 'number' &&
    Number.isInteger(source.status) &&
    source.status >= 400 &&
    source.status <= 599
      ? source.status
      : undefined;
  const code =
    typeof source.code === 'string' && safeCodes.has(source.code)
      ? source.code
      : undefined;

  const failure = `Could not ${operation} the connector.`;
  let message = `${failure} Trigger setup failed.`;
  let hint: string | undefined =
    operation === 'update'
      ? 'Inspect the connector before retrying; trigger setup may have changed.'
      : undefined;
  if (status !== undefined && status < 500) {
    message = `${failure} The API rejected the request.`;
    if (status === 400 && code === 'bad_request') {
      message = `${failure} The connector or trigger input is invalid.`;
      hint = `Check the supplied fields with \`vercel connect ${operation} --help\`.`;
    } else if (status === 409 && code === 'conflict') {
      message = `${failure} The request conflicts with an existing connector or trigger setup.`;
      hint =
        operation === 'create'
          ? 'Check existing connectors and the requested name before trying again.'
          : 'Inspect the connector and its trigger state before trying again.';
    } else if (status === 401) {
      message = `${failure} Authentication was rejected.`;
      hint = 'Check your credentials and selected account.';
    } else if (status === 403) {
      message = `${failure} Access was denied.`;
      hint = 'Check the selected team and your permissions.';
    }
  }

  if (json) {
    client.stderr.write(
      `${JSON.stringify({ status: 'error', reason: 'api_error', message, ...(hint ? { hint } : {}), data: { ...(status !== undefined ? { status } : {}), ...(code ? { code } : {}) } })}\n`
    );
    return;
  }
  // Pass only controlled diagnostics to the shared renderer, never the original
  // error's stack, serverMessage, or arbitrary response properties.
  printError(Object.assign(new Error(message), { status, code }), client);
  if (status !== undefined) output.print(`  HTTP Status: ${status}\n`);
  if (code) output.print(`  API Code: ${code}\n`);
  if (hint) output.print(`\n  ${hint}\n`);
}

/** Collect verification input and prepare any manual post-creation setup. */
export async function prepareTriggerSetup(
  client: Client,
  options: {
    service: string;
    serviceName: string;
    methodType?: ConnexServiceTypeInfo;
    connectorType?: string;
    connectionMethod?: string;
    operation?: 'create' | 'update';
    json: boolean;
    stdinPayload: boolean;
    suppliedInput?: JSONObject;
  }
): Promise<
  | {
      input?: JSONObject;
      registrationInput?: JSONObject;
      authorizationScopes?: string[];
      manualSetupInstructions?: string;
      postCreationSchema?: Record<string, unknown>;
      serviceName: string;
      exitCode?: never;
    }
  | {
      input?: never;
      registrationInput?: never;
      authorizationScopes?: never;
      manualSetupInstructions?: never;
      exitCode: number;
    }
> {
  let serviceName = options.serviceName;
  let typeInfo: ConnexServiceTypeInfo | undefined = options.methodType;
  if (!options.methodType) {
    // Creation can supply its selected method directly. Updates and data-only
    // creation resolve the same schemas from the service registry here.
    try {
      const serviceInfo = await fetchConnexServiceInfo(client, options.service);
      serviceName = serviceInfo?.name ?? serviceName;
      const type =
        options.connectorType ??
        serviceInfo?.discovery?.type.type ??
        serviceInfo?.types?.[0]?.type;
      const matchingMethods = serviceInfo?.connectionMethods?.filter(
        method => method.type.type === type
      );
      // An explicit method owns its schema. Never substitute a different method
      // with the same type. Older connectors can resolve an unambiguous type.
      typeInfo = options.connectionMethod
        ? serviceInfo?.connectionMethods?.find(
            method => method.connectionMethod === options.connectionMethod
          )?.type
        : serviceInfo?.discovery?.type.type === type
          ? serviceInfo?.discovery?.type
          : (serviceInfo?.types?.find(candidate => candidate.type === type) ??
            (matchingMethods?.length === 1
              ? matchingMethods[0].type
              : undefined));
    } catch {
      reportError('Could not load trigger verification requirements.', 1);
      return { exitCode: 1 };
    }
  }

  if (options.operation === 'update') {
    if (!typeInfo || typeInfo.supportsTriggers === undefined) {
      reportError(
        'Could not load trigger requirements for this connector. Check its connection method in the dashboard and try again.',
        1
      );
      return { exitCode: 1 };
    }
    if (!typeInfo.supportsTriggers) {
      reportError('This connector does not support triggers.', 2);
      return { exitCode: 2 };
    }
  }

  const schema = typeInfo?.triggerVerificationInputSchema;
  const registrationSchema = typeInfo?.triggerRegistrationInputSchema;
  const registrationSupported = typeInfo?.triggerRegistrationSupported === true;
  const registrationRequired = typeInfo?.triggerRegistrationRequired === true;
  let suppliedInput: TriggerInput | undefined;
  if (options.suppliedInput !== undefined) {
    const contract = describeTriggerInput(typeInfo);
    const help = triggerInputHelpCommand(options.service);
    if (contract.status !== 'available') {
      reportError(
        contract.status === 'unsupported'
          ? `This connection method does not support triggers. See \`${help}\`.`
          : `Trigger input schema is unavailable. See \`${help}\` when the API is reachable.`,
        contract.status === 'unsupported' ? 2 : 1
      );
      return { exitCode: contract.status === 'unsupported' ? 2 : 1 };
    }
    const issues = validateTriggerInput(options.suppliedInput, contract.schema);
    if (issues.length) {
      const message = `Invalid --trigger-input. See \`${help}\` for required fields and an example.`;
      if (options.json) {
        client.stderr.write(
          `${JSON.stringify({ status: 'error', reason: 'invalid_arguments', message, data: { issues } })}\n`
        );
      } else {
        output.error(message);
        for (const issue of issues)
          output.print(`  ${issue.field}: ${issue.reason}\n`);
      }
      return { exitCode: 2 };
    }
    suppliedInput = options.suppliedInput as TriggerInput;
  }
  const interactive =
    canPromptOnTerminal(client) && !options.json && !options.stdinPayload;
  if (
    (registrationRequired && !registrationSupported) ||
    (registrationSupported && !registrationSchema)
  ) {
    reportError(
      'The API returned incomplete trigger registration requirements.',
      1
    );
    return { exitCode: 1 };
  }
  // Optional registration is a choice, not consent supplied by --yes.
  if (
    registrationSupported &&
    !registrationRequired &&
    !interactive &&
    !suppliedInput
  ) {
    reportError(
      'Choose automatic trigger registration with a registration object in --trigger-input, or run interactively without --json or --format=json and without piping stdin.',
      2
    );
    return { exitCode: 2 };
  }
  const registrationProperties =
    typeInfo?.triggerRegistrationInputSchema?.properties;
  const instructions =
    typeof schema?.triggerUrlInstructions === 'string'
      ? schema.triggerUrlInstructions.trim()
      : '';
  const postCreationSchema = typeInfo?.triggerPostCreationInputSchema;
  const postCreationProperties = postCreationSchema?.properties;
  const hasPostCreationFields =
    isJSONObject(postCreationProperties) &&
    Object.keys(postCreationProperties).length > 0;
  if (hasPostCreationFields) {
    try {
      for (const field of Object.values(postCreationProperties)) {
        if (
          !isJSONObject(field) ||
          field.readOnly !== true ||
          field.type !== 'string'
        ) {
          throw new Error('Unsupported post-creation field');
        }
        new Ajv({ logger: false }).compile(field);
      }
    } catch {
      reportError(
        'The API returned an unsupported post-creation trigger schema.',
        1
      );
      return { exitCode: 1 };
    }
  }
  let needsManualSetup =
    !registrationSupported &&
    (Boolean(instructions) ||
      hasPostCreationFields ||
      (typeInfo?.supportsTriggers === true &&
        typeInfo.triggerRegistrationSupported === false &&
        // App types also report false, but have no registration schema.
        // Their webhook setup is handled by the existing app creation flow.
        isJSONObject(typeInfo.triggerRegistrationInputSchema) &&
        (!isJSONObject(registrationProperties) ||
          Object.keys(registrationProperties).length === 0)));
  if (suppliedInput && registrationSupported && !registrationRequired) {
    needsManualSetup = suppliedInput.registration === undefined;
  }
  if (needsManualSetup && !interactive) {
    reportError(
      'Manual webhook setup requires an interactive terminal. Run without --json or --format=json, and supply connector credentials without piping stdin.',
      2
    );
    return { exitCode: 2 };
  }

  let sectionStarted = false;
  function beginStep() {
    output.print(
      sectionStarted ? '\n' : `\n  ${chalk.bold('Trigger Setup')}\n`
    );
    sectionStarted = true;
  }
  const result = suppliedInput
    ? { input: suppliedInput.verification, error: undefined }
    : await collectTriggerInput(client, schema, {
        ...options,
        kind: 'verification',
        beginStep,
      });
  if (result.error !== undefined) {
    const exitCode = result.exitCode ?? 2;
    reportError(result.error, exitCode);
    return { exitCode };
  }
  let register =
    registrationRequired || suppliedInput?.registration !== undefined;
  if (registrationSupported && !registrationRequired && !suppliedInput) {
    beginStep();
    try {
      register = await client.withEscapePromptCancellation(() =>
        client.input.select({
          message: `How should triggers be set up in ${remoteText(serviceName)}?`,
          choices: [
            { name: 'Register automatically', value: true },
            { name: 'Set up manually', value: false },
          ],
        })
      );
    } catch (error) {
      if (!isPromptCanceledError(error)) throw error;
      reportError('Trigger setup canceled.', 130);
      return { exitCode: 130 };
    }
    needsManualSetup = !register;
  }

  let registrationInput: JSONObject | undefined;
  if (register) {
    const registration = suppliedInput
      ? { input: suppliedInput.registration, error: undefined }
      : await collectTriggerInput(client, registrationSchema, {
          ...options,
          kind: 'registration',
          beginStep,
        });
    if (registration.error !== undefined) {
      const exitCode = registration.exitCode ?? 2;
      reportError(registration.error, exitCode);
      return { exitCode };
    }
    // An explicit empty object requests registration even when no fields exist.
    registrationInput = registration.input ?? {};
  }
  const manualSetupInstructions = needsManualSetup
    ? typeof schema?.triggerUrlInstructions === 'string' &&
      schema.triggerUrlInstructions.trim()
      ? schema.triggerUrlInstructions
      : `Set the trigger URL below as the webhook endpoint in your ${remoteText(serviceName)} settings.`
    : undefined;
  return {
    input: result.input,
    registrationInput,
    authorizationScopes:
      register && typeInfo?.triggerRegistrationAuthorization?.subject === 'user'
        ? typeInfo.triggerRegistrationAuthorization.scopes
        : undefined,
    manualSetupInstructions,
    serviceName,
    ...(needsManualSetup && hasPostCreationFields
      ? { postCreationSchema }
      : {}),
  };

  function reportError(message: string, exitCode: number) {
    if (options.json) {
      client.stderr.write(
        `${JSON.stringify({ status: 'error', reason: exitCode === 2 ? 'invalid_arguments' : 'trigger_verification_failed', message })}\n`
      );
    } else {
      output.error(message);
    }
  }
}

/** Acknowledge manual provider setup; this does not verify webhook delivery. */
export async function completeTriggerSetup(
  client: Client,
  connectorId: string,
  instructions: string,
  serviceName: string,
  postCreationSchema?: Record<string, unknown>,
  operation: 'create' | 'update' = 'create'
): Promise<number> {
  const id = remoteText(connectorId);
  const triggerUrl = `https://connect.vercel.com/trigger/${encodeURIComponent(connectorId)}`;
  output.print('\n');
  printTriggerText(
    client,
    `Connector ${id} has been ${operation === 'create' ? 'created' : 'updated'}. Trigger setup is still required in ${remoteText(serviceName)}.`
  );
  output.print('\n');
  // Preserve paragraphs and numbered steps, but sanitize each remote line.
  const text = connexMarkdownToPlainText(instructions)
    .trimEnd()
    .replace(/\r?\n\s*\r?\n(?=\d+\. )/g, '\n');
  for (const line of text.split(/\r?\n/)) {
    printTriggerText(client, remoteText(line));
  }
  output.print(`\n  ${chalk.cyan(triggerUrl)}\n\n`);

  if (postCreationSchema) {
    const exitCode = await revealPostCreationFields(
      client,
      connectorId,
      postCreationSchema
    );
    if (exitCode !== 0) {
      printPendingSetup();
      return exitCode;
    }
  }

  try {
    const confirmed = await client.withEscapePromptCancellation(() =>
      client.input.confirm(
        `Have you set up triggers in your ${remoteText(serviceName)} settings?`,
        false
      )
    );
    if (confirmed) return 0;
  } catch (error) {
    if (!isPromptCanceledError(error)) throw error;
    output.print('\n');
    printTriggerText(client, 'Stopped waiting for webhook setup.');
    printPendingSetup();
    return 130;
  }

  output.print('\n');
  printTriggerText(
    client,
    `Trigger setup is incomplete. You can continue setup from the connector in the dashboard if you want to enable triggers in your ${remoteText(serviceName)} settings.`
  );
  return 0;

  function printPendingSetup() {
    output.print('\n');
    printTriggerText(
      client,
      `Connector ${id} still exists; trigger setup is not confirmed.`
    );
    printTriggerText(
      client,
      `Finish configuring the URL above in your ${remoteText(serviceName)} settings. Do not create the connector again.`
    );
  }
}

/** Reveal only declared read-only fields, once all are available and valid. */
async function revealPostCreationFields(
  client: Client,
  connectorId: string,
  schema: Record<string, unknown>
): Promise<number> {
  const controller = new AbortController();
  let canceled: number | undefined;
  let timedOut = false;
  const onInterrupt = () => {
    canceled = 130;
    controller.abort();
  };
  const onTerminate = () => {
    canceled = 143;
    controller.abort();
  };
  const onHangup = () => {
    canceled = 129;
    controller.abort();
  };
  process.on('SIGINT', onInterrupt);
  process.on('SIGTERM', onTerminate);
  process.on('SIGHUP', onHangup);
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 5 * 60_000);
  try {
    const properties = isJSONObject(schema.properties) ? schema.properties : {};
    const fields = Object.entries(properties).map(([name, field]) => {
      if (
        !isJSONObject(field) ||
        field.readOnly !== true ||
        field.type !== 'string'
      ) {
        throw new Error('Unsupported post-creation field');
      }
      return {
        name,
        field,
        validate: new Ajv({ logger: false }).compile(field),
      };
    });
    if (fields.length === 0) return 0;
    printTriggerText(
      client,
      'Waiting for trigger verification details (up to 5 minutes). Press Ctrl+C to stop waiting.'
    );
    while (!controller.signal.aborted) {
      const response = await client.fetch<unknown>(
        `/v1/connect/connectors/${encodeURIComponent(connectorId)}/trigger-post-creation`,
        { signal: controller.signal, retry: { retries: 0 } }
      );
      if (!isJSONObject(response) || !Array.isArray(response.fields)) {
        throw new Error('Invalid post-creation response');
      }
      const entries = response.fields;
      const values = fields.map(({ name, validate }) => {
        const entry = entries.find(
          item => isJSONObject(item) && item.name === name
        );
        if (!isJSONObject(entry) || entry.status === 'pending')
          return undefined;
        if (
          entry.status !== 'available' ||
          typeof entry.value !== 'string' ||
          !validate(entry.value) ||
          remoteText(entry.value) !== entry.value
        ) {
          throw new Error('Invalid post-creation value');
        }
        return entry.value;
      });
      if (controller.signal.aborted) break;
      if (values.every(value => value !== undefined)) {
        for (const [index, { name, field }] of fields.entries()) {
          if (typeof field.description === 'string') {
            printTriggerText(
              client,
              remoteText(connexMarkdownToPlainText(field.description))
            );
          }
          const label = remoteText(
            typeof field.title === 'string' ? field.title : name
          );
          // This is the explicitly requested secret-delivery channel. Never
          // repeat the value in diagnostics, receipts, or debug output.
          if (client.stdout.isTTY) {
            client.stdout.write(`  ${label}: ${chalk.cyan(values[index])}\n`);
          } else {
            printTriggerText(client, `${label} (copy the value from stdout):`);
            client.stdout.write(`${values[index]}\n`);
          }
        }
        output.print('\n');
        return 0;
      }
      await delay(2_000, undefined, { signal: controller.signal });
    }
  } catch {
    // Responses and errors may contain the token; do not log them.
  } finally {
    clearTimeout(timeout);
    process.off('SIGINT', onInterrupt);
    process.off('SIGTERM', onTerminate);
    process.off('SIGHUP', onHangup);
  }
  if (canceled) {
    printTriggerText(
      client,
      'Stopped waiting for trigger verification details.'
    );
    return canceled;
  }
  output.error(
    timedOut
      ? 'Timed out waiting for trigger verification details.'
      : 'Could not retrieve trigger verification details. Check your access and finish setup in the dashboard.'
  );
  return 1;
}

/** Keep wrapped prose in the gutter, with hanging indents for numbered steps. */
function printTriggerText(client: Client, text: string) {
  if (!text.trim()) {
    output.print('\n');
    return;
  }
  const width = client.stderr.columns || 80;
  const marker = text.match(/^\d+\.\s+/)?.[0] ?? '';
  const continuation = ' '.repeat(2 + marker.length);
  const lines: string[] = [];
  let line = `  ${marker}`;
  let hasWord = false;
  for (const word of text.slice(marker.length).trim().split(/\s+/)) {
    if (hasWord && line.length + word.length + 1 > width) {
      lines.push(line);
      line = `${continuation}${word}`;
    } else {
      line += hasWord ? ` ${word}` : word;
    }
    hasWord = true;
  }
  lines.push(line);
  // Never split a URL or ID even if it exceeds the available width.
  output.print(`${lines.join('\n')}\n`);
}

/** Keep each schema and payload separate while sharing the guided input UI. */
async function collectTriggerInput(
  client: Client,
  schema: Record<string, unknown> | undefined,
  options: {
    json: boolean;
    stdinPayload: boolean;
    kind: 'verification' | 'registration';
    beginStep: () => void;
  }
): Promise<
  { input?: JSONObject; error?: never } | { error: string; exitCode?: 130 }
> {
  if (!schema) return {};
  const properties = isJSONObject(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required : [];
  const fields = Object.entries(properties).filter(
    ([key, field]) =>
      required.includes(key) && isJSONObject(field) && field.readOnly !== true
  );
  if (
    fields.length > 0 &&
    (!canPromptOnTerminal(client) || options.json || options.stdinPayload)
  ) {
    return {
      error: `Trigger ${options.kind} requires interactive input or --trigger-input @<path>. Run this command in a terminal without --json or --format=json, or supply the required fields with --trigger-input.`,
    };
  }

  const ajv = new Ajv({ logger: false });
  let validate: ReturnType<typeof ajv.compile>;
  let validators: Array<ReturnType<typeof ajv.compile>>;
  try {
    validate = ajv.compile(schema);
    validators = fields.map(([, field]) => ajv.compile(field as JSONObject));
  } catch {
    return {
      error: `The API returned an unsupported trigger ${options.kind} schema.`,
    };
  }

  const input: JSONObject = {};
  for (const [index, [key, field]] of fields.entries()) {
    if (!isJSONObject(field)) continue;
    options.beginStep();
    const label = remoteText(
      typeof field.title === 'string' ? field.title : key
    );
    if (typeof field.description === 'string') {
      printTriggerText(
        client,
        remoteText(connexMarkdownToPlainText(field.description))
      );
    }
    const parse = (value: string): JSONValue =>
      field.type === 'string' ? value : JSON.parse(value);
    const prompt = {
      message: field.type === 'string' ? `${label}:` : `${label} (JSON):`,
      validate: (value: string) => {
        try {
          return (
            validators[index](parse(value)) === true ||
            'Enter a value matching the required field format.'
          );
        } catch {
          return 'Enter valid JSON matching the required field format.';
        }
      },
    };
    const secret =
      field.encrypted === true || /secret|token|password|key/i.test(key);
    try {
      const choices =
        !secret && field.type === 'array' && Array.isArray(field.options)
          ? field.options.flatMap(option =>
              isJSONObject(option) && typeof option.value === 'string'
                ? [
                    {
                      name: remoteText(
                        typeof option.label === 'string'
                          ? option.label
                          : option.value
                      ),
                      value: option.value,
                    },
                  ]
                : []
            )
          : [];
      if (choices.length > 0) {
        input[key] = await client.withEscapePromptCancellation(() =>
          client.input.checkbox({
            message: `${label}:`,
            instructions: CHECKBOX_INSTRUCTIONS,
            choices,
            validate: items =>
              validators[index](
                items.map(item => ('value' in item ? item.value : undefined))
              ) === true || 'Select values matching the required field format.',
          })
        );
        continue;
      }
      const value = await client.withEscapePromptCancellation(() =>
        // The text prompt keeps its separator even when empty. Mask secret
        // values during editing and after submission without changing them.
        client.input.text({
          ...prompt,
          ...(secret
            ? { transformer: (value: string) => '*'.repeat(value.length) }
            : {}),
        })
      );
      input[key] = parse(value);
    } catch (error) {
      if (isPromptCanceledError(error)) {
        return { error: `Trigger ${options.kind} canceled.`, exitCode: 130 };
      }
      throw error;
    }
  }
  // Never print validator errors: they can contain credential values.
  if (validate(input) !== true) {
    return {
      error: `Trigger ${options.kind} fields do not match the API schema. Check the provider requirements and try again.`,
    };
  }
  return Object.keys(input).length > 0 ? { input } : {};
}
