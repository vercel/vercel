#!/usr/bin/env node
import { readFileSync, writeFileSync } from 'fs';
import { resolve } from 'path';

interface JSONSchema {
  type?: string;
  properties?: Record<string, any>;
  enum?: (string | null)[];
  items?: any;
  additionalItems?: boolean | any;
  required?: string[];
  description?: string;
  deprecated?: boolean;
  maxLength?: number;
  minLength?: number;
  minimum?: number;
  maximum?: number;
  oneOf?: any[];
  anyOf?: any[];
  dependencies?: Record<string, string[] | any>;
  allOf?: any[];
  additionalProperties?: boolean | any;
  patternProperties?: Record<string, any>;
  $ref?: string;
  const?: string | number | boolean;
  private?: boolean;
}

const HEADER = `/**
 * AUTO-GENERATED — DO NOT EDIT
 *
 * This file is generated from the vercel.json OpenAPI schema.
 * To modify, update scripts/generate-types.ts and re-run:
 *   pnpm generate-types
 *
 * Schema: https://openapi.vercel.sh/vercel.json
 */
`;

function generateEnumType(name: string, values: (string | null)[]): string {
  const items = values
    .map(v => (v === null ? 'null' : `'${v}'`))
    .join('\n  | ');
  return `export type ${name} =\n  | ${items};`;
}

function escapeComment(text: string): string {
  return text.replace(/\*\//g, '*\\/');
}

function generateJSDoc(schema: JSONSchema, indent = ''): string {
  const lines: string[] = [];

  if (schema.description) {
    lines.push(`${indent}/**`);
    lines.push(`${indent} * ${escapeComment(schema.description)}`);
    if (schema.deprecated) {
      lines.push(`${indent} * @deprecated`);
    }
    if (schema.private) {
      lines.push(`${indent} * @private`);
    }
    lines.push(`${indent} */`);
  } else if (schema.deprecated || schema.private) {
    lines.push(`${indent}/**`);
    if (schema.deprecated) {
      lines.push(`${indent} * @deprecated`);
    }
    if (schema.private) {
      lines.push(`${indent} * @private`);
    }
    lines.push(`${indent} */`);
  }

  return lines.join('\n');
}

const CONSTRAINT_ONLY_KEYS = new Set([
  'required',
  'not',
  'minProperties',
  'maxProperties',
]);

/**
 * A `oneOf`/`anyOf` whose branches only add constraints, such as
 * `anyOf: [{ required: ['root'] }, { required: ['image'] }]`, describes which
 * of the surrounding schema's properties must be set rather than alternative
 * types. Converting each branch would turn the whole schema into `any`.
 */
function isConstraintOnlyUnion(branches: JSONSchema[]): boolean {
  return branches.every(branch =>
    Object.keys(branch).every(key => CONSTRAINT_ONLY_KEYS.has(key))
  );
}

function convertSchemaType(schema: JSONSchema, depth = 0): string {
  const indent = '  '.repeat(depth);

  if (schema.const !== undefined) {
    if (typeof schema.const === 'string') return `'${schema.const}'`;
    return String(schema.const);
  }

  if (schema.enum) {
    return schema.enum.map(v => (v === null ? 'null' : `'${v}'`)).join(' | ');
  }

  if (schema.oneOf && !isConstraintOnlyUnion(schema.oneOf)) {
    return schema.oneOf.map(s => convertSchemaType(s, depth)).join(' | ');
  }

  if (schema.anyOf && !isConstraintOnlyUnion(schema.anyOf)) {
    return schema.anyOf.map(s => convertSchemaType(s, depth)).join(' | ');
  }

  if (schema.type === 'array') {
    if (Array.isArray(schema.items)) {
      const itemSchemas: JSONSchema[] = [...schema.items];
      if (
        schema.additionalItems &&
        typeof schema.additionalItems === 'object'
      ) {
        itemSchemas.push(schema.additionalItems);
      }
      const itemTypes = [
        ...new Set(itemSchemas.map(item => convertSchemaType(item, depth))),
      ];
      return itemTypes.length === 1
        ? `${itemTypes[0]}[]`
        : `(${itemTypes.join(' | ')})[]`;
    }
    if (schema.items) {
      const itemType = convertSchemaType(schema.items, depth);
      const isUnion =
        schema.items.oneOf ||
        schema.items.anyOf ||
        (schema.items.enum && schema.items.enum.length > 1);
      if (isUnion) {
        return `(${itemType})[]`;
      }
      return `${itemType}[]`;
    }
    return 'any[]';
  }

  if (schema.type === 'object') {
    if (
      schema.additionalProperties === false &&
      !schema.properties &&
      !schema.patternProperties
    ) {
      return 'Record<string, never>';
    }

    if (
      schema.additionalProperties &&
      typeof schema.additionalProperties === 'object'
    ) {
      const valueType = convertSchemaType(schema.additionalProperties, depth);
      return `Record<string, ${valueType}>`;
    }

    if (schema.patternProperties) {
      const values = Object.values(schema.patternProperties);
      if (values.length > 0) {
        const valueType = convertSchemaType(values[0], depth);
        return `Record<string, ${valueType}>`;
      }
    }

    if (schema.properties) {
      const lines: string[] = ['{'];
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        const jsdoc = generateJSDoc(propSchema, indent + '  ');
        if (jsdoc) {
          lines.push(jsdoc);
        }
        const optional = !schema.required?.includes(key) ? '?' : '';
        const propType = convertSchemaType(propSchema, depth + 1);
        lines.push(`${indent}  ${key}${optional}: ${propType};`);
      }
      lines.push(`${indent}}`);
      return lines.join('\n');
    }

    return 'Record<string, any>';
  }

  if (Array.isArray(schema.type)) {
    return schema.type
      .map(t => {
        if (t === 'null') return 'null';
        if (t === 'string') return 'string';
        if (t === 'number') return 'number';
        if (t === 'boolean') return 'boolean';
        if (t === 'object') return 'object';
        if (t === 'array') return 'any[]';
        return 'any';
      })
      .join(' | ');
  }

  switch (schema.type) {
    case 'string':
      return 'string';
    case 'number':
    case 'integer':
      return 'number';
    case 'boolean':
      return 'boolean';
    case 'null':
      return 'null';
    default:
      return 'any';
  }
}

function generateRoutingTypes(schema: JSONSchema): string[] {
  const output: string[] = [];

  const redirectsItemSchema = schema.properties?.redirects?.items;
  const rewritesItemSchema = schema.properties?.rewrites?.items;
  const headersItemSchema = schema.properties?.headers?.items;
  const hasVariants = redirectsItemSchema?.properties?.has?.items?.anyOf;

  if (!hasVariants) return output;

  const hostVariant = hasVariants.find(
    (v: any) => v.properties?.type?.enum?.[0] === 'host'
  );
  const valueSchema = hostVariant?.properties?.value;
  if (valueSchema) {
    output.push(
      `/**\n * Value for condition matching - can be a string or an operator object\n */`
    );
    output.push(
      `export type MatchableValue = ${convertSchemaType(valueSchema, 0)};`
    );
    output.push('');
  }

  output.push(
    `/**\n * Condition for matching in redirects, rewrites, and headers\n */`
  );
  output.push('export type Condition =');
  for (const variant of hasVariants) {
    const types = variant.properties?.type?.enum;
    const required = variant.required || [];
    const typeStr = types.map((t: string) => `'${t}'`).join(' | ');
    const parts: string[] = [`type: ${typeStr}`];
    for (const key of Object.keys(variant.properties || {})) {
      if (key === 'type') continue;
      const optional = !required.includes(key) ? '?' : '';
      parts.push(
        `${key}${optional}: ${key === 'value' ? 'MatchableValue' : 'string'}`
      );
    }
    output.push(`  | { ${parts.join('; ')} }`);
  }
  output.push(';');
  output.push('');

  output.push(
    `/**\n * The object form of MatchableValue (excludes the plain string shorthand)\n */`
  );
  output.push(
    'export type MatchableValueObject = Exclude<MatchableValue, string>;'
  );
  output.push('');

  const typeOverrides: Record<string, string> = {
    has: 'Condition[]',
    missing: 'Condition[]',
    headers: 'Header[]',
  };

  function generateInterface(
    name: string,
    itemSchema: JSONSchema,
    doc: string
  ) {
    if (!itemSchema?.properties) return;
    output.push(`/**\n * ${doc}\n */`);
    output.push(`export interface ${name} {`);
    for (const [key, propSchema] of Object.entries(
      itemSchema.properties as Record<string, JSONSchema>
    )) {
      const jsdoc = generateJSDoc(propSchema, '  ');
      if (jsdoc) output.push(jsdoc);
      const optional = !itemSchema.required?.includes(key) ? '?' : '';
      const propType = typeOverrides[key] || convertSchemaType(propSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  generateInterface(
    'Header',
    headersItemSchema?.properties?.headers?.items,
    'HTTP header key/value pair'
  );
  generateInterface(
    'Redirect',
    redirectsItemSchema,
    'Redirect definition matching vercel.json schema'
  );
  generateInterface(
    'Rewrite',
    rewritesItemSchema,
    'Rewrite definition matching vercel.json schema'
  );
  generateInterface(
    'HeaderRule',
    headersItemSchema,
    'Header rule definition matching vercel.json schema'
  );

  output.push(`/**\n * Union type for all routing helper outputs\n */`);
  output.push(
    'export type RouteType = Redirect | Rewrite | HeaderRule | any; // Route is internal to router'
  );
  output.push('');

  return output;
}

function generateTypes(schema: JSONSchema): string {
  const output: string[] = [HEADER];

  // Extract Framework enum
  const frameworkProp = schema.properties?.framework;
  if (frameworkProp?.enum) {
    output.push(generateEnumType('Framework', frameworkProp.enum));
    output.push('');
  }

  // Generate specific interfaces for nested objects
  const functionsProp = schema.properties?.functions?.patternProperties;
  if (functionsProp) {
    const functionConfigSchema = Object.values(functionsProp)[0] as JSONSchema;
    output.push('export interface FunctionConfig {');

    if (functionConfigSchema.properties) {
      for (const [key, propSchema] of Object.entries(
        functionConfigSchema.properties
      )) {
        const jsdoc = generateJSDoc(propSchema, '  ');
        if (jsdoc) {
          output.push(jsdoc);
        }
        const optional = !functionConfigSchema.required?.includes(key)
          ? '?'
          : '';
        const propType = convertSchemaType(propSchema, 1);
        output.push(`  ${key}${optional}: ${propType};`);
      }
    }

    output.push('}');
    output.push('');
  }

  // Generate CronJob interface
  const cronsProp = schema.properties?.crons;
  if (cronsProp?.items) {
    output.push('export interface CronJob {');
    const cronSchema = cronsProp.items as JSONSchema;
    if (cronSchema.properties) {
      for (const [key, propSchema] of Object.entries(cronSchema.properties)) {
        const jsdoc = generateJSDoc(propSchema, '  ');
        if (jsdoc) {
          output.push(jsdoc);
        }
        const optional = !cronSchema.required?.includes(key) ? '?' : '';
        const propType = convertSchemaType(propSchema, 1);
        output.push(`  ${key}${optional}: ${propType};`);
      }
    }
    output.push('}');
    output.push('');
  }

  // Generate ScheduleDefinition: shared fields plus exactly one target field.
  // `schedules` keys them by name.
  const schedulesProp = schema.properties?.schedules;
  if (schedulesProp?.additionalProperties) {
    const scheduleSchema = schedulesProp.additionalProperties as JSONSchema;
    const properties = scheduleSchema.properties ?? {};
    const targetKeys: string[] = (scheduleSchema.oneOf ?? []).flatMap(
      (branch: JSONSchema) => branch.required ?? []
    );
    // Properties that depend on a target key are emitted inside its branch.
    const targetOptions = new Map<string, string[]>();
    for (const [key, required] of Object.entries(
      scheduleSchema.dependencies ?? {}
    )) {
      if (!Array.isArray(required) || required.length !== 1) continue;
      const [targetKey] = required;
      if (!targetKeys.includes(targetKey)) continue;
      targetOptions.set(targetKey, [
        ...(targetOptions.get(targetKey) ?? []),
        key,
      ]);
    }
    const dependentKeys = [...targetOptions.values()].flat();

    output.push(
      '/**\n * A schedule without its name, which is its key in `schedules`.\n */'
    );
    output.push('export type ScheduleDefinition = {');
    for (const [key, propSchema] of Object.entries(properties)) {
      if (targetKeys.includes(key) || dependentKeys.includes(key)) continue;
      const jsdoc = generateJSDoc(propSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }
      const optional = !scheduleSchema.required?.includes(key) ? '?' : '';
      const propType = convertSchemaType(propSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    if (targetKeys.length === 0) {
      output.push('};');
    } else {
      output.push('} & (');
      for (const key of targetKeys) {
        const propSchema = properties[key];
        const jsdoc = generateJSDoc(propSchema, '      ');
        output.push('  | {');
        if (jsdoc) {
          output.push(jsdoc);
        }
        output.push(`      ${key}: ${convertSchemaType(propSchema, 3)};`);
        for (const optionKey of targetOptions.get(key) ?? []) {
          const optionJsdoc = generateJSDoc(properties[optionKey], '      ');
          if (optionJsdoc) {
            output.push(optionJsdoc);
          }
          output.push(
            `      ${optionKey}?: ${convertSchemaType(properties[optionKey], 3)};`
          );
        }
        for (const otherKey of targetKeys) {
          if (otherKey !== key) {
            output.push(`      ${otherKey}?: never;`);
          }
        }
        output.push('    }');
      }
      output.push(');');
    }
    output.push('');
  }

  // Generate GitConfig interface
  const gitProp = schema.properties?.git;
  if (gitProp?.properties) {
    output.push('export interface GitDeploymentConfig {');
    output.push('  [branch: string]: boolean;');
    output.push('}');
    output.push('');

    output.push('export interface GitConfig {');
    for (const [key, propSchema] of Object.entries(gitProp.properties)) {
      const jsdoc = generateJSDoc(propSchema as JSONSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }
      const optional = '?';
      let propType = convertSchemaType(propSchema as JSONSchema, 1);
      if (key === 'deploymentEnabled') {
        propType = 'boolean | GitDeploymentConfig';
      }
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  // Generate GithubConfig interface
  const githubProp = schema.properties?.github;
  if (githubProp?.properties) {
    output.push('export interface GithubConfig {');
    for (const [key, propSchema] of Object.entries(githubProp.properties)) {
      const jsdoc = generateJSDoc(propSchema as JSONSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }
      const optional = '?';
      const propType = convertSchemaType(propSchema as JSONSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  // Generate ImageConfig interface
  const imagesProp = schema.properties?.images;
  if (imagesProp?.properties) {
    output.push('export interface ImageConfig {');
    for (const [key, propSchema] of Object.entries(imagesProp.properties)) {
      const jsdoc = generateJSDoc(propSchema as JSONSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }
      const optional = !imagesProp.required?.includes(key) ? '?' : '';
      const propType = convertSchemaType(propSchema as JSONSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  // Generate ProbeConfig interface
  const probesProp = schema.properties?.probes;
  if (probesProp?.items?.properties) {
    output.push('export interface ProbeConfig {');
    const probeSchema = probesProp.items as JSONSchema;
    for (const [key, propSchema] of Object.entries(probeSchema.properties!)) {
      const jsdoc = generateJSDoc(propSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }
      const optional = !probeSchema.required?.includes(key) ? '?' : '';
      const propType = convertSchemaType(propSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  output.push(...generateRoutingTypes(schema));

  // Generate other helper types
  const wildcardProp = schema.properties?.wildcard;
  if (wildcardProp?.items?.properties) {
    output.push('export interface WildcardDomain {');
    const wildcardSchema = wildcardProp.items as JSONSchema;
    for (const [key, propSchema] of Object.entries(
      wildcardSchema.properties!
    )) {
      const optional = !wildcardSchema.required?.includes(key) ? '?' : '';
      const propType = convertSchemaType(propSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  const buildProp = schema.properties?.build;
  if (buildProp?.properties) {
    output.push('export interface BuildConfig {');
    for (const [key, propSchema] of Object.entries(buildProp.properties)) {
      const optional = '?';
      const propType = convertSchemaType(propSchema as JSONSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  const buildsProp = schema.properties?.builds;
  if (buildsProp?.items?.properties) {
    output.push('export interface BuildItem {');
    const buildItemSchema = buildsProp.items as JSONSchema;
    for (const [key, propSchema] of Object.entries(
      buildItemSchema.properties!
    )) {
      const optional = !buildItemSchema.required?.includes(key) ? '?' : '';
      const propType = convertSchemaType(propSchema, 1);
      output.push(`  ${key}${optional}: ${propType};`);
    }
    output.push('}');
    output.push('');
  }

  // Generate main VercelConfig interface
  output.push('export interface VercelConfig {');

  if (schema.properties) {
    for (const [key, propSchema] of Object.entries(schema.properties)) {
      // Skip $schema as it's generated separately
      if (key === '$schema') continue;

      const jsdoc = generateJSDoc(propSchema, '  ');
      if (jsdoc) {
        output.push(jsdoc);
      }

      const optional = !schema.required?.includes(key) ? '?' : '';
      let propType: string;

      // Custom handling for specific properties
      switch (key) {
        case 'framework':
          propType = 'Framework';
          break;
        case 'functions':
          propType = 'Record<string, FunctionConfig>';
          break;
        case 'crons':
          propType = 'CronJob[]';
          break;
        case 'schedules':
          propType = 'Record<string, ScheduleDefinition>';
          break;
        case 'git':
          propType = 'GitConfig';
          break;
        case 'github':
          propType = 'GithubConfig';
          break;
        case 'images':
          propType = 'ImageConfig';
          break;
        case 'probes':
          propType = 'ProbeConfig[]';
          break;
        case 'wildcard':
          propType = 'WildcardDomain[]';
          break;
        case 'build':
          propType = 'BuildConfig';
          break;
        case 'builds':
          propType = 'BuildItem[]';
          break;
        case 'headers':
          propType = 'HeaderRule[]';
          break;
        case 'redirects':
          propType = 'Redirect[]';
          break;
        case 'rewrites':
          propType = 'Rewrite[]';
          break;
        case 'routes':
          propType = 'RouteType[]';
          break;
        default:
          propType = convertSchemaType(propSchema, 1);
      }

      output.push(`  ${key}${optional}: ${propType};`);
    }
  }

  output.push('}');
  output.push('');
  output.push('');
  output.push(`/**
 * Runtime placeholder for VercelConfig to allow named imports.
 */
export const VercelConfig = {};`);

  return output.join('\n');
}

const SCHEMA_URL = 'https://openapi.vercel.sh/vercel.json';

async function loadSchema(source: string): Promise<JSONSchema> {
  if (!/^https?:\/\//.test(source)) {
    console.log(`Reading schema from: ${source}`);
    return JSON.parse(readFileSync(resolve(source), 'utf-8'));
  }
  console.log(`Fetching schema from: ${source}`);
  const res = await fetch(source);
  if (!res.ok) throw new Error(`Failed to fetch schema: ${res.status}`);
  return res.json();
}

async function main() {
  try {
    const outputPath = resolve(__dirname, '../src/types.ts');

    // An optional local path or URL, e.g. to generate from an unreleased schema.
    const schema = await loadSchema(process.argv[2] ?? SCHEMA_URL);

    console.log('Generating TypeScript types...');
    const types = generateTypes(schema);

    console.log(`Writing types to: ${outputPath}`);
    writeFileSync(outputPath, types, 'utf-8');

    console.log('✅ Successfully generated types!');
  } catch (error) {
    console.error('❌ Failed to generate types:', error);
    process.exit(1);
  }
}

main();
