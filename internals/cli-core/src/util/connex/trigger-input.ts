import { createReadStream } from 'node:fs';
import { resolve } from 'node:path';
import type { Readable } from 'node:stream';
import Ajv, { type ErrorObject } from 'ajv';
import type { JSONObject, JSONValue } from '@vercel-internals/types';
import type Client from '../client';
import output from '../../output-manager';
import { isJSONObject } from '../client';
import { remoteText } from '../output/remote-text';
import type { ConnexServiceTypeInfo } from './connection-methods';

export type TriggerInput = {
  verification?: JSONObject;
  registration?: JSONObject;
};

export type TriggerInputIssue = { field: string; reason: string };
export type TriggerInputSchema =
  | { status: 'available'; schema: JSONObject; example: JSONObject }
  | { status: 'unavailable' | 'unsupported'; schema: null; example: null };

const emptySchema: Record<string, unknown> = {
  type: 'object',
  properties: {},
  additionalProperties: false,
};

export const MAX_TRIGGER_INPUT_BYTES = 1024 * 1024;
export const TRIGGER_INPUT_TIMEOUT_MS = 30_000;

class TriggerInputReadError extends Error {}

async function readBoundedInput(stream: Readable): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const timeout = setTimeout(() => {
    stream.destroy(
      new TriggerInputReadError(
        'Timed out reading --trigger-input after 30 seconds. Close stdin after sending JSON, or use a file.'
      )
    );
  }, TRIGGER_INPUT_TIMEOUT_MS);
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > MAX_TRIGGER_INPUT_BYTES) {
        throw new TriggerInputReadError(
          '--trigger-input must not exceed 1 MiB.'
        );
      }
      chunks.push(Uint8Array.from(bytes));
    }
    return Buffer.concat(chunks).toString('utf8');
  } finally {
    clearTimeout(timeout);
  }
}

/** One contract for both help and validation; never infer registration support. */
export function describeTriggerInput(
  type?: ConnexServiceTypeInfo
): TriggerInputSchema {
  if (!type || type.supportsTriggers === undefined) {
    return { status: 'unavailable', schema: null, example: null };
  }
  if (!type.supportsTriggers) {
    return { status: 'unsupported', schema: null, example: null };
  }
  if (
    (type.triggerRegistrationRequired && !type.triggerRegistrationSupported) ||
    (type.triggerRegistrationSupported && !type.triggerRegistrationInputSchema)
  ) {
    return { status: 'unavailable', schema: null, example: null };
  }
  const verification = writableSchema(
    type.triggerVerificationInputSchema ?? emptySchema
  );
  const properties: JSONObject = { verification: verification as JSONObject };
  const required: string[] = [];
  if (Array.isArray(verification.required) && verification.required.length) {
    required.push('verification');
  }
  if (type.triggerRegistrationSupported) {
    properties.registration = writableSchema(
      type.triggerRegistrationInputSchema as JSONObject
    );
    if (type.triggerRegistrationRequired) required.push('registration');
  }
  const schema: JSONObject = {
    type: 'object',
    properties,
    required,
    additionalProperties: false,
  };
  try {
    new Ajv({ logger: false }).compile(schema);
  } catch {
    return { status: 'unavailable', schema: null, example: null };
  }
  // Include optional registration to illustrate how to opt in. Never copy API
  // defaults or examples, which could contain credentials.
  const example = Object.fromEntries(
    Object.entries(properties).map(([key, field]) => [key, exampleValue(field)])
  );
  return { status: 'available', schema, example };
}

function writableSchema(schema: Record<string, unknown>): JSONObject {
  // The API publishes checkbox choices as metadata. Apply the same choices to
  // flag input so JSON and interactive registration accept the same events.
  if (
    schema.type === 'array' &&
    isJSONObject(schema.items) &&
    Array.isArray(schema.options)
  ) {
    const choices = schema.options.flatMap(option =>
      isJSONObject(option) && typeof option.value === 'string'
        ? [option.value]
        : []
    );
    if (choices.length > 0 && schema.items.type === 'string') {
      return {
        ...(schema as JSONObject),
        items: {
          ...schema.items,
          allOf: [
            ...(Array.isArray(schema.items.allOf) ? schema.items.allOf : []),
            { enum: choices },
          ],
        },
      };
    }
  }
  if (!isJSONObject(schema.properties)) return schema as JSONObject;
  const readOnly = Object.entries(schema.properties)
    .filter(([, field]) => isJSONObject(field) && field.readOnly === true)
    .map(([key]) => key);
  return {
    ...(schema as JSONObject),
    properties: Object.fromEntries(
      Object.entries(schema.properties).map(([key, field]) => [
        key,
        readOnly.includes(key)
          ? false
          : isJSONObject(field)
            ? writableSchema(field)
            : field,
      ])
    ),
    ...(Array.isArray(schema.required)
      ? {
          required: schema.required.filter(
            (key): key is string =>
              typeof key === 'string' && !readOnly.includes(key)
          ),
        }
      : {}),
  };
}

function exampleValue(schema: JSONValue, depth = 0): JSONValue {
  if (depth > 8) return '<VALUE>';
  if (!isJSONObject(schema)) return '<VALUE>';
  if (schema.encrypted === true) return '<SECRET>';
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0];
  switch (schema.type) {
    case 'object': {
      const properties = isJSONObject(schema.properties)
        ? schema.properties
        : {};
      const required = Array.isArray(schema.required) ? schema.required : [];
      return Object.fromEntries(
        Object.entries(properties)
          .filter(
            ([key, field]) =>
              required.includes(key) &&
              isJSONObject(field) &&
              field.readOnly !== true
          )
          .map(([key, field]) => [key, exampleValue(field, depth + 1)])
      );
    }
    case 'array': {
      const option = Array.isArray(schema.options)
        ? schema.options[0]
        : undefined;
      return [
        isJSONObject(option) && option.value !== undefined
          ? option.value
          : exampleValue(schema.items ?? {}, depth + 1),
      ];
    }
    case 'boolean':
      return true;
    case 'integer':
    case 'number':
      return typeof schema.minimum === 'number' ? schema.minimum : 1;
    default:
      return '<VALUE>';
  }
}

/** Errors use schema-owned paths and fixed reasons, never values or unknown keys. */
export function validateTriggerInput(
  input: JSONObject,
  schema: JSONObject
): TriggerInputIssue[] {
  const validate = new Ajv({ logger: false, allErrors: true }).compile(schema);
  if (validate(input)) return [];
  return (validate.errors ?? []).map(error => ({
    field: schemaField(error, schema),
    reason:
      error.keyword === 'required'
        ? 'required'
        : error.keyword === 'additionalProperties'
          ? 'unknown_fields'
          : 'invalid_value',
  }));
}

function schemaField(error: ErrorObject, schema: JSONObject): string {
  const parts = error.schemaPath
    .replace(/^#\//, '')
    .split('/')
    .map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  let node: JSONValue = schema;
  const fields: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    if (!isJSONObject(node)) break;
    if (parts[i] === 'properties' && isJSONObject(node.properties)) {
      const key = parts[++i];
      if (!Object.hasOwn(node.properties, key)) break;
      fields.push(remoteText(key));
      node = node.properties[key];
    } else {
      node = node[parts[i]];
    }
  }
  if (error.keyword === 'required' && isJSONObject(node)) {
    const missing: unknown =
      'missingProperty' in error.params
        ? error.params.missingProperty
        : undefined;
    if (
      typeof missing === 'string' &&
      Array.isArray(node.required) &&
      node.required.includes(missing)
    ) {
      fields.push(remoteText(missing));
    }
  }
  return fields.join('.') || 'trigger-input';
}

/** Shared flag preflight for creation and update; runs before any requests. */
export async function readTriggerInputOptions(
  client: Client,
  flags: {
    '--triggers'?: boolean;
    '--trigger-input'?: string;
    '--data'?: string;
  },
  options: { json: boolean; helpCommand: string }
): Promise<
  | { input?: JSONObject; stdinPayload: boolean; exitCode?: never }
  | { input?: never; stdinPayload?: never; exitCode: 2 }
> {
  const source = flags['--trigger-input'];
  const triggerStdin = source === '@-' || source === '-';
  const dataStdin = flags['--data'] === '@-';
  const stdinPayload = triggerStdin || dataStdin;
  if (source === undefined) return { stdinPayload };

  let input: JSONObject | undefined;
  let error: string | undefined;
  if (!flags['--triggers']) {
    error = 'The --trigger-input option requires --triggers.';
  } else if (triggerStdin && dataStdin) {
    error =
      '--data and --trigger-input cannot both read stdin. Use a file for one input.';
  } else {
    try {
      input = await readTriggerInput(client, source);
    } catch (err) {
      error = (err as Error).message;
    }
  }
  if (error) {
    const message = `${error} See \`${options.helpCommand}\`.`;
    if (options.json) {
      client.stderr.write(
        `${JSON.stringify({ status: 'error', reason: 'invalid_arguments', message })}\n`
      );
    } else {
      output.error(message);
    }
    return { exitCode: 2 };
  }
  if (!options.json && !source.startsWith('@') && source !== '-') {
    output.warning(
      'Inline trigger input can expose secrets in shell history and process listings. Use --trigger-input @<path> or --trigger-input @-.'
    );
  }
  return { input, stdinPayload };
}

export async function readTriggerInput(
  client: Client,
  source: string
): Promise<JSONObject> {
  let raw = source;
  if (source === '@-' || source === '-') {
    if (client.stdin.isTTY)
      throw new Error(
        'Pipe JSON to --trigger-input @- or use --trigger-input @<path>.'
      );
    try {
      raw = await readBoundedInput(client.stdin);
    } catch (error) {
      if (error instanceof TriggerInputReadError) throw error;
      throw new Error('Could not read --trigger-input from stdin.');
    }
  } else if (source.startsWith('@')) {
    if (source.length === 1)
      throw new Error('Provide a file path after --trigger-input @.');
    try {
      raw = await readBoundedInput(
        createReadStream(resolve(client.cwd, source.slice(1)))
      );
    } catch (error) {
      if (error instanceof TriggerInputReadError) throw error;
      throw new Error(
        'Could not read the --trigger-input file. Check its path and permissions.'
      );
    }
  }
  if (Buffer.byteLength(raw, 'utf8') > MAX_TRIGGER_INPUT_BYTES) {
    throw new TriggerInputReadError('--trigger-input must not exceed 1 MiB.');
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(
      'Invalid JSON for --trigger-input. Expected an object with verification and optional registration objects.'
    );
  }
  if (!isJSONObject(parsed))
    throw new Error('The --trigger-input value must be a JSON object.');
  return parsed;
}

export function triggerInputHelpCommand(service: string): string {
  const selector = /^[a-z][a-z0-9-]*$/.test(service) ? service : '<SERVICE>';
  return `vercel connect create ${selector} --help`;
}
