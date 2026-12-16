# @vercel/oidc-verify

## 1.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

## 0.1.0

### Minor Changes

- 73e3c99: Move `verifyVercelOidcToken` from `@vercel/oidc` to the new `@vercel/oidc-verify` package, so `@vercel/oidc` no longer depends on `jose`. Import `verifyVercelOidcToken` from `@vercel/oidc-verify` instead.
- 0732ce1: `verifyVercelOidcToken` now requires `ownerId` when `projectId` is `'*'`; an `audience` alone is no longer accepted as the only tenant restriction. To accept tokens from any team, pass `ownerId: '*'` together with an `audience` and check `owner_id` yourself. `createConnectWebhookVerifier` rejects `ownerId: '*'` with `projectId: '*'`.

### Patch Changes

- 8066211: `verifyVercelOidcToken` now rejects a token that carries an `act` claim (a token Vercel exchanged for another recipient) unless a non-empty `audience` is passed. Callers that verify exchanged tokens must pass the audience they expect.
