import type { Container } from '#storm/testserver-sdk';
import { build } from './build.ts';
import type {
  AnyFactoryDefinition,
  FactoryInput,
  FactoryOptionsOf,
  FactoryOutput,
} from './definition.ts';
import { definitions } from './definitions.ts';

// The factory client tests use, shaped like vercel/front's
// `@pyra/testing-factories` client: `factories.teams.build(data, options)`,
// `factories.tokens.tokens.build(data)`. Unlike front's, each call is checked
// against its definition in `definitions.ts` (`build.ts`), and goes through
// storm's `container.buildUntyped`, which records it for the failure report.

/**
 * One factory: `build(data, options)` checks `data` and `options` against the
 * factory's definition, sends them, and returns the checked response. `data`
 * may be left out when the factory needs no field.
 */
export interface Factory<D extends AnyFactoryDefinition> {
  build(...args: BuildArgs<D>): Promise<FactoryOutput<D>>;
}

/** `build`'s arguments: `data` is optional when `{}` is valid input. */
type BuildArgs<D extends AnyFactoryDefinition> =
  {} extends FactoryInput<D>
    ? [data?: FactoryInput<D>, options?: FactoryOptionsOf<D>]
    : [data: FactoryInput<D>, options?: FactoryOptionsOf<D>];

/** A client for a tree of definitions: a `Factory` for each definition, at its key. */
export type FactoriesOf<T> = {
  readonly [K in keyof T]: T[K] extends AnyFactoryDefinition
    ? Factory<T[K]>
    : FactoriesOf<T[K]>;
};

/** The client for this package's definitions. */
export type Factories = FactoriesOf<typeof definitions>;

/** The factory client for this package's definitions, over `container`. */
export function createFactories(
  container: Pick<Container, 'buildUntyped'>
): Factories {
  return factoriesFor(container, definitions);
}

/** A factory client for any tree of definitions, over `container`. */
export function factoriesFor<T extends object>(
  container: Pick<Container, 'buildUntyped'>,
  tree: T
): FactoriesOf<T> {
  const client: Record<string, unknown> = {};
  for (const [key, node] of Object.entries(tree)) {
    client[key] = isDefinition(node)
      ? {
          build: (data: unknown = {}, options?: unknown) =>
            build(container, node, data as never, options as never),
        }
      : factoriesFor(container, node as object);
  }
  return client as FactoriesOf<T>;
}

function isDefinition(node: unknown): node is AnyFactoryDefinition {
  return (
    typeof node === 'object' &&
    node !== null &&
    'path' in node &&
    'input' in node &&
    'output' in node
  );
}
