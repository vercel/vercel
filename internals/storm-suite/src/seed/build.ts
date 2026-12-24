import type { Container, FactoryOptions } from '#storm/testserver-sdk';
import type { z } from 'zod';
import type {
  AnyFactoryDefinition,
  FactoryInput,
  FactoryOptionsOf,
  FactoryOutput,
} from './definition.ts';

// The checking half of vercel-labs/cnc
// `libs/testserver-sdk/ts/src/factories/build.ts` (commit ea38b5a). The call
// itself goes through storm's `container.buildUntyped`, which sends it,
// records it in `container.factoryCalls` and throws `TestserverCallError` when
// it fails, as `container.build` does. Only plain data crosses into storm: a
// zod type of this package's zod never reaches a storm function typed with
// storm's zod (see "Factory layer" in the README).

/**
 * What part of a factory call was refused before it was sent: the data, which
 * the definition's `input` schema rejected, or the options, which its
 * `options` schema rejected.
 */
export type FactoryInputPart = 'input' | 'options';

/**
 * A factory call was refused before anything was sent: its definition
 * rejected the data or the options passed to it. `part` says which; a refused
 * call has no record.
 */
export class FactoryInputError extends Error {
  override readonly name = 'FactoryInputError';
  readonly path: string;
  readonly part: FactoryInputPart;
  readonly issues: readonly z.core.$ZodIssue[];

  constructor(
    path: string,
    part: FactoryInputPart,
    message: string,
    issues: readonly z.core.$ZodIssue[] = []
  ) {
    super(message);
    this.path = path;
    this.part = part;
    this.issues = issues;
  }
}

/**
 * A factory answered with a response its definition's output schema rejects:
 * the definition has drifted from Testserver, or Testserver changed. The
 * error and the call record in `container.factoryCalls` hold the response.
 */
export class FactoryOutputError extends Error {
  override readonly name = 'FactoryOutputError';
  readonly path: string;
  readonly checkedAgainst: string;
  readonly issues: readonly z.core.$ZodIssue[];
  readonly response: unknown;

  constructor(
    definition: AnyFactoryDefinition,
    issues: readonly z.core.$ZodIssue[],
    response: unknown
  ) {
    super(
      `factory ${definition.path} answered with a response its definition, checked against vercel/api ${definition.checkedAgainst}, rejects${describeIssue(issues)}`
    );
    this.path = definition.path;
    this.checkedAgainst = definition.checkedAgainst;
    this.issues = issues;
    this.response = response;
  }
}

/**
 * Builds one entity through `definition` in `container`: checks `data`
 * against its input schema and `options`, when given, against its options
 * schema, when it has one, sends the parsed values with
 * `container.buildUntyped`, and returns the response parsed by its output
 * schema. A definition with no options schema sends `options` unchecked.
 * Throws a `FactoryInputError` before sending (`part` `input` or `options`),
 * storm's `TestserverCallError` when the call fails, and a
 * `FactoryOutputError` when the response doesn't match the definition.
 */
export async function build<D extends AnyFactoryDefinition>(
  container: Pick<Container, 'buildUntyped'>,
  definition: D,
  data: FactoryInput<D>,
  options?: FactoryOptionsOf<D>
): Promise<FactoryOutput<D>> {
  const input = definition.input.safeParse(data);
  if (!input.success) {
    throw new FactoryInputError(
      definition.path,
      'input',
      `factory ${definition.path} rejected its input${describeIssue(input.error.issues)}`,
      input.error.issues
    );
  }
  const checked = checkOptions(definition, options);
  const response = await container.buildUntyped(
    definition.path,
    input.data,
    checked
  );
  const output = definition.output.safeParse(response);
  if (!output.success) {
    throw new FactoryOutputError(definition, output.error.issues, response);
  }
  return output.data as FactoryOutput<D>;
}

/** `options` as its definition's options schema parsed them, or as given when it has none or none were given. */
function checkOptions(
  definition: AnyFactoryDefinition,
  options: FactoryOptions | undefined
): FactoryOptions | undefined {
  if (options === undefined || definition.options === undefined) {
    return options;
  }
  const parsed = definition.options.safeParse(options);
  if (!parsed.success) {
    throw new FactoryInputError(
      definition.path,
      'options',
      `factory ${definition.path} rejected its options${describeIssue(parsed.error.issues)}`,
      parsed.error.issues
    );
  }
  return parsed.data;
}

/** `: <message>` for the first issue, with ` at <field>` when it has a path. */
function describeIssue(issues: readonly z.core.$ZodIssue[]): string {
  const issue = issues[0];
  if (issue === undefined) return '';
  const field =
    issue.path.length === 0 ? '' : ` at ${issue.path.map(String).join('.')}`;
  return `${field}: ${issue.message}`;
}
