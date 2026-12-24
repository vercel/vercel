/**
 * The kinds of credentials a Marketplace resource accepts, as the API names
 * them: `static` for long-lived secrets, `oidc` for OIDC tokens.
 */
export const CREDENTIAL_TYPES = ['static', 'oidc'] as const;

export type CredentialType = (typeof CREDENTIAL_TYPES)[number];

/** A requested change of a resource's credential types. */
export interface CredentialTypesTransition {
  to: CredentialType[];
  /** Unix time in milliseconds. */
  requestedAt: number;
  /** Unix time in milliseconds. Unset while the change is pending. */
  completedAt?: number;
}

function isCredentialType(value: string): value is CredentialType {
  return (CREDENTIAL_TYPES as readonly string[]).includes(value);
}

/**
 * Reads `--credential-types`, which is repeatable and also takes a
 * comma-separated list. Returns `undefined` when it wasn't passed.
 */
export function parseCredentialTypesOption(
  values: string[] | undefined
): { credentialTypes?: CredentialType[] } | { error: string } {
  if (values === undefined) {
    return {};
  }
  const items = values.flatMap(value => value.split(',')).map(v => v.trim());
  if (items.length === 0 || items.some(item => item === '')) {
    return {
      error: `--credential-types needs a value: ${CREDENTIAL_TYPES.join(', ')}, or both separated by a comma.`,
    };
  }
  const unknown = items.filter(item => !isCredentialType(item));
  if (unknown.length > 0) {
    return {
      error: `Unknown credential type ${unknown.map(item => `"${item}"`).join(', ')} for --credential-types. Use ${CREDENTIAL_TYPES.join(' or ')}.`,
    };
  }
  if (new Set(items).size !== items.length) {
    return { error: 'Each credential type can be passed only once.' };
  }
  return { credentialTypes: items as CredentialType[] };
}

export function isSameCredentialTypes(
  a: readonly CredentialType[],
  b: readonly CredentialType[]
): boolean {
  return a.length === b.length && a.every(type => b.includes(type));
}

/** A set of credential types in the dashboard's words. */
export function describeCredentialTypes(
  credentialTypes: readonly CredentialType[]
): string {
  if (!credentialTypes.includes('static')) {
    return 'OIDC tokens only';
  }
  if (!credentialTypes.includes('oidc')) {
    return 'Long-lived secrets only';
  }
  return 'Long-lived secrets and OIDC tokens';
}

/** The value to pass to `--credential-types`, in a stable order. */
export function formatCredentialTypesArg(
  credentialTypes: readonly CredentialType[]
): string {
  return CREDENTIAL_TYPES.filter(type => credentialTypes.includes(type)).join(
    ','
  );
}

export function isCredentialTypesTransitionPending(
  transition: CredentialTypesTransition | undefined
): transition is CredentialTypesTransition {
  return transition !== undefined && transition.completedAt === undefined;
}
