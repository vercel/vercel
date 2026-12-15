import type { BuilderFunctions } from './types';

const SERVICES_CONFIG_KEYS = ['services', 'experimentalServicesV2'] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toExperimentalTriggers(
  functions: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(functions).map(([pattern, fn]) => {
      if (
        !isRecord(fn) ||
        fn.triggers === undefined ||
        fn.experimentalTriggers !== undefined
      ) {
        return [pattern, fn];
      }
      const { triggers, ...rest } = fn;
      return [pattern, { ...rest, experimentalTriggers: triggers }];
    })
  );
}

/**
 * Returns `config` with each function's `triggers` renamed to
 * `experimentalTriggers`, in `functions` and in service functions.
 *
 * `triggers` is the stable name of `experimentalTriggers`, while builders, the
 * Vercel API and the build container read `experimentalTriggers`. A function
 * that sets both is left as it is for validation to reject.
 */
export function normalizeFunctionTriggers<
  T extends { functions?: BuilderFunctions },
>(config: T): T {
  const normalized: Record<string, unknown> = { ...config };
  if (isRecord(config.functions)) {
    normalized.functions = toExperimentalTriggers(config.functions);
  }
  for (const key of SERVICES_CONFIG_KEYS) {
    const services = normalized[key];
    if (!isRecord(services)) continue;
    normalized[key] = Object.fromEntries(
      Object.entries(services).map(([name, service]) => [
        name,
        isRecord(service) && isRecord(service.functions)
          ? { ...service, functions: toExperimentalTriggers(service.functions) }
          : service,
      ])
    );
  }
  return normalized as T;
}

export function queueTopicsOverlap(a: string, b: string): boolean {
  if (a.endsWith('*') && b.startsWith(a.slice(0, -1))) return true;
  if (b.endsWith('*') && a.startsWith(b.slice(0, -1))) return true;
  return a === b;
}
