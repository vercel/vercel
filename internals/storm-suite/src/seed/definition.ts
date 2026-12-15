import type { FactoryOptions } from '#storm/testserver-sdk';
import type { z } from 'zod';

// Copied from vercel-labs/cnc `libs/testserver-sdk/ts/src/factories/definition.ts`
// (commit ea38b5a). This repository owns it now: see "Factory layer" in the
// README. Its schemas use this package's zod, so never pass a definition to a
// storm function typed with zod, such as storm's `defineFactory` or
// `container.build`; `build.ts` checks it here and sends plain data.

/** A factory definition's options schema: strict, as its input is. */
export type FactoryOptionsSchema = z.ZodObject<
  z.core.$ZodShape,
  z.core.$strict
>;

/**
 * The typed, schema-checked description of one factory.
 *
 * - `path` is the factory's path under `/_/factories/`, with `/` for nesting (`tokens/tokens`).
 * - `checkedAgainst` is the `vercel/api` commit the schemas were checked against.
 * - `input` is strict: an unknown field is rejected before anything is sent, because Testserver may ignore it.
 * - `output` is loose: declared fields are checked and typed, and the rest pass through untyped. It declares only
 *   the fields that code outside the seed tests reads, such as an id or a token's secret: a response that drifts at a
 *   declared field fails every call, so each extra field is one more way for a vercel/api change to fail every test.
 *   A test checks the rest of what a factory stored by reading it back through the API.
 * - `options`, when present, is strict like `input` and checks the options a call passes, the second element of the
 *   `[data, options]` body. Without it a call's options are `FactoryOptions`, sent unchecked.
 */
export interface FactoryDefinition<
  InputShape extends z.core.$ZodShape,
  OutputShape extends z.core.$ZodShape,
  Options extends FactoryOptionsSchema | undefined = undefined,
> {
  readonly path: string;
  readonly checkedAgainst: string;
  readonly input: z.ZodObject<InputShape, z.core.$strict>;
  readonly output: z.ZodObject<OutputShape, z.core.$loose>;
  readonly options?: Options;
}

/** Any factory definition. */
export type AnyFactoryDefinition = FactoryDefinition<
  z.core.$ZodShape,
  z.core.$ZodShape,
  FactoryOptionsSchema | undefined
>;

/** What a definition's factory takes. */
export type FactoryInput<D extends AnyFactoryDefinition> = z.input<D['input']>;

/** What a definition's factory returns, past its output schema. */
export type FactoryOutput<D extends AnyFactoryDefinition> = z.output<
  D['output']
>;

/** The options a definition's factory takes: its `options` schema's input, or `FactoryOptions` when it has none. */
export type FactoryOptionsOf<D extends AnyFactoryDefinition> = OptionsInput<
  Exclude<D['options'], undefined>
>;

/** `Schema`'s input, or `FactoryOptions` for no schema (`never`). */
type OptionsInput<Schema> = [Schema] extends [never]
  ? FactoryOptions
  : Schema extends FactoryOptionsSchema
    ? z.input<Schema>
    : FactoryOptions;

/**
 * Why `path` is no factory path, or `undefined` when it is one or more `/`-separated names of letters, digits,
 * `_` and `-`.
 */
export function checkFactoryPath(path: string): string | undefined {
  return /^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path)
    ? undefined
    : `factory path ${JSON.stringify(path)} must be names of letters, digits, "_" and "-", separated by "/"`;
}

/** Declares a factory definition, with an `options` schema or without one. */
export function defineFactory<
  InputShape extends z.core.$ZodShape,
  OutputShape extends z.core.$ZodShape,
  Options extends FactoryOptionsSchema | undefined = undefined,
>(
  definition: FactoryDefinition<InputShape, OutputShape, Options>
): FactoryDefinition<InputShape, OutputShape, Options> {
  const problem = checkFactoryPath(definition.path);
  if (problem !== undefined) throw new TypeError(problem);
  return definition;
}
