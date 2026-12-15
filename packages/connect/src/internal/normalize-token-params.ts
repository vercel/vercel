import type { ConnectTokenParams, ConnectTokenSubject } from '../token.js';

export function normalizeTokenSubject(
  subject: ConnectTokenSubject
): ConnectTokenSubject {
  // Untyped callers can omit the subject; Connect then resolves the caller, so
  // the request goes out without one instead of throwing here.
  if (!subject) {
    return subject;
  }
  if (
    (subject.type === undefined || subject.type === 'token') &&
    typeof subject.token === 'string'
  ) {
    return { type: 'token', token: subject.token };
  }
  return subject;
}

export function normalizeTokenParams(
  params: ConnectTokenParams
): ConnectTokenParams {
  const {
    installationId,
    audience,
    scopes,
    resources,
    authorizationDetails,
    validityBufferMs,
  } = params;

  return {
    subject: normalizeTokenSubject(params.subject),
    ...(installationId !== undefined && { installationId }),
    ...(audience !== undefined && { audience }),
    scopes: scopes === undefined ? ['*'] : scopes,
    ...(resources !== undefined && { resources }),
    ...(authorizationDetails !== undefined && { authorizationDetails }),
    ...(validityBufferMs !== undefined && { validityBufferMs }),
  };
}
