import type { ScopeOptionValues } from './target';
import { OPTION_SCOPES, type OptionScope } from './scopes';

/** The telemetry method each scope option needs, e.g. `trackCliOptionProject`. */
export type ScopeOptionTelemetry = {
  [S in OptionScope as `trackCliOption${Capitalize<S>}`]: (
    value: string | undefined
  ) => void;
};

export function trackScopeOptions(
  telemetry: ScopeOptionTelemetry,
  opts: ScopeOptionValues
) {
  for (const scope of OPTION_SCOPES) {
    const method = `trackCliOption${capitalize(scope)}` as const;
    telemetry[method](opts[`--${scope}`]);
  }
}

function capitalize<S extends string>(value: S): Capitalize<S> {
  return `${value[0].toUpperCase()}${value.slice(1)}` as Capitalize<S>;
}
