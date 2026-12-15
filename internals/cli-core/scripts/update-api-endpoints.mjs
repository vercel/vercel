// Writes `src/commands/help-command/api-endpoints.json`: the API endpoints
// that `vercel help search` finds. The CLI has the file in its build, so the
// search works offline and makes no request.
//
// Run it to add endpoints that the API has since the last run:
//
//   node scripts/update-api-endpoints.mjs
//   node scripts/update-api-endpoints.mjs path/to/openapi.json
//
// Without a path, it downloads the public OpenAPI document of the Vercel API,
// which is the document that `vercel api` reads.
import { execFileSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const OPENAPI_URL = 'https://openapi.vercel.sh/';
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
// `vercel api` sets these from `--scope`, so a caller does not give them.
const GLOBAL_QUERY_PARAMETERS = new Set(['teamId', 'slug']);

/**
 * The schema that `schema` names. The parts of an `allOf` are one schema,
 * together with the fields that the schema has itself.
 */
function resolveSchema(spec, schema, depth = 0) {
  if (!schema || depth > 10) {
    return undefined;
  }
  if (schema.$ref) {
    const match = /^#\/components\/schemas\/(.+)$/.exec(schema.$ref);
    return match
      ? resolveSchema(spec, spec.components?.schemas?.[match[1]], depth + 1)
      : undefined;
  }
  if (schema.allOf?.length) {
    const merged = {
      ...schema,
      allOf: undefined,
      properties: { ...schema.properties },
      required: [...(schema.required ?? [])],
    };
    for (const part of schema.allOf) {
      const resolved = resolveSchema(spec, part, depth + 1);
      Object.assign(merged.properties, resolved?.properties);
      merged.required.push(...(resolved?.required ?? []));
      merged.oneOf ??= resolved?.oneOf;
      merged.anyOf ??= resolved?.anyOf;
    }
    return merged;
  }
  return schema;
}

/** The alternatives of `schema` (`oneOf` or `anyOf`), each one resolved. */
function alternativesOf(spec, schema) {
  return (schema?.oneOf ?? schema?.anyOf ?? [])
    .map(alternative => resolveSchema(spec, alternative))
    .filter(Boolean);
}

/** The JSON type of `schema`, without `null`, or `undefined` for none. */
function typeOf(schema) {
  const type = [schema?.type].flat().find(name => name && name !== 'null');
  if (type) {
    return type;
  }
  return schema?.properties ? 'object' : schema?.items ? 'array' : undefined;
}

/**
 * How `vercel api` gets the value of a field. A string goes as it is. A
 * number or a boolean is read from its text. An array or an object is JSON,
 * and so is a field with no type, because a string is valid JSON text too.
 */
function fieldType(spec, schema) {
  const resolved = resolveSchema(spec, schema);
  const types = new Set(
    [resolved, ...alternativesOf(spec, resolved)].map(typeOf).filter(Boolean)
  );
  if (types.has('string')) {
    return 'string';
  }
  if (types.size === 1 && (types.has('integer') || types.has('number'))) {
    return 'number';
  }
  if (types.size === 1 && types.has('boolean')) {
    return 'boolean';
  }
  return 'json';
}

/** The one value that `schema` allows, when it allows only one string. */
function onlyValue(spec, schema) {
  const resolved = resolveSchema(spec, schema);
  const values =
    resolved?.const !== undefined ? [resolved.const] : (resolved?.enum ?? []);
  return values.length === 1 && typeof values[0] === 'string'
    ? values[0]
    : undefined;
}

/**
 * The properties and the required names of an object schema. When the
 * schema has alternatives, the call has the fields of one of them: the one
 * that is an object and requires the fewest fields. That is one valid call.
 * Returns `undefined` when the schema is not an object, or no alternative is.
 */
function objectFields(spec, schema, depth = 0) {
  if (!schema || typeOf(schema) === 'array' || depth > 5) {
    return undefined;
  }
  const properties = { ...schema.properties };
  const required = [...(schema.required ?? [])];
  const alternatives = alternativesOf(spec, schema);
  if (alternatives.length) {
    const objects = alternatives
      .map(alternative => objectFields(spec, alternative, depth + 1))
      .filter(Boolean)
      .sort((a, b) => a.required.length - b.required.length);
    if (!objects.length) {
      return undefined;
    }
    Object.assign(properties, objects[0].properties);
    required.push(...objects[0].required);
  }
  return { properties, required: [...new Set(required)] };
}

/**
 * The body of a call to `operation`:
 *
 * - `fields`: the fields of the JSON object that the call must have. A field
 *   has a `value` when the schema allows only one.
 * - `unsupported`: `vercel api` cannot send the body. It sends an object of
 *   fields, so it cannot send a body that is not JSON or that is an array.
 */
function getBody(spec, operation) {
  const content = operation.requestBody?.content;
  if (!content || Object.keys(content).length === 0) {
    return {};
  }
  if (!content['application/json']) {
    return { unsupported: true };
  }
  const schema = resolveSchema(spec, content['application/json'].schema);
  if (!schema) {
    return {};
  }
  const object = objectFields(spec, schema);
  if (!object) {
    return { unsupported: true };
  }
  const fields = object.required.map(name => {
    const property = object.properties[name];
    const value = onlyValue(spec, property);
    if (value !== undefined) {
      return { name, value };
    }
    const type = fieldType(spec, property);
    return type === 'string' ? { name } : { name, type };
  });
  return fields.length ? { fields } : {};
}

// `/v9/projects` as the name `/vN/projects` and the version 9. A path with no
// version is not a version of a path that has one, so it keeps its own name.
function splitVersion(path) {
  const match = /^\/v(\d+)(\/.*)$/.exec(path);
  return match ? [`/vN${match[2]}`, Number(match[1])] : [path, 0];
}

/**
 * The endpoints of `spec` that `vercel help search` shows, each with the
 * inputs that a call must have.
 *
 * Left out: an endpoint that is deprecated, an endpoint with no summary (it
 * has nothing to find it by), an endpoint whose body `vercel api` cannot
 * send, and each older version of an endpoint that has a newer one.
 */
export function getEndpoints(spec) {
  const endpoints = [];
  for (const [path, pathItem] of Object.entries(spec.paths ?? {})) {
    for (const method of METHODS) {
      const operation = pathItem[method];
      const summary = (operation?.summary ?? pathItem.summary ?? '')
        .trim()
        .replace(/\.$/, '');
      if (
        !operation ||
        operation.deprecated ||
        !summary ||
        /\bdeprecated\b/i.test(summary)
      ) {
        continue;
      }
      const body = getBody(spec, operation);
      if (body.unsupported) {
        continue;
      }
      const query = [
        ...(pathItem.parameters ?? []),
        ...(operation.parameters ?? []),
      ]
        .filter(
          parameter =>
            parameter.in === 'query' &&
            parameter.required &&
            !GLOBAL_QUERY_PARAMETERS.has(parameter.name)
        )
        .map(parameter => parameter.name);
      endpoints.push({
        method: method.toUpperCase(),
        path,
        id: operation.operationId ?? '',
        summary,
        tags: operation.tags ?? [],
        // The inputs that a call must have, apart from the ones in the path.
        ...(query.length ? { query } : {}),
        ...(body.fields ? { body: body.fields } : {}),
      });
    }
  }

  // The newest version of an endpoint is the one to call.
  const newest = new Map();
  for (const endpoint of endpoints) {
    const [rest, version] = splitVersion(endpoint.path);
    const key = `${endpoint.method} ${rest}`;
    newest.set(key, Math.max(newest.get(key) ?? 0, version));
  }
  // The same order on every machine: it does not depend on the locale.
  const order = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return endpoints
    .filter(endpoint => {
      const [rest, version] = splitVersion(endpoint.path);
      return newest.get(`${endpoint.method} ${rest}`) === version;
    })
    .sort((a, b) => order(a.path, b.path) || order(a.method, b.method));
}

async function readSpec(path) {
  if (path) {
    return JSON.parse(readFileSync(path, 'utf8'));
  }
  const response = await fetch(OPENAPI_URL);
  if (!response.ok) {
    throw new Error(`${OPENAPI_URL} answered ${response.status}`);
  }
  return response.json();
}

// A test imports `getEndpoints`. Only a direct run writes the file. The path
// of the run can be a link, so both paths are the real ones.
const isDirectRun =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
if (isDirectRun) {
  const outputPath = fileURLToPath(
    new URL('../src/commands/help-command/api-endpoints.json', import.meta.url)
  );
  const endpoints = getEndpoints(await readSpec(process.argv[2]));
  writeFileSync(outputPath, `${JSON.stringify({ endpoints }, null, 2)}\n`);
  // The repository's formatter decides the final layout of the file.
  execFileSync('pnpm', ['exec', 'biome', 'format', '--write', outputPath], {
    stdio: 'inherit',
  });
  console.log(`Wrote ${endpoints.length} endpoints to ${outputPath}`);
}
