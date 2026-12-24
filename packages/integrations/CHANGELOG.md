# @vercel/integrations

## 1.0.2

### Patch Changes

- Updated dependencies [b4a6492]
  - @vercel/oidc@6.0.1

## 1.0.1

### Patch Changes

- e4f9b90: Document minting `getIntegrationToken` tokens as a team member with a Vercel token, and explain the env var prefix in `<product-alias>[/<env-var-prefix>]`.

## 1.0.0

### Major Changes

- 9e9c9e6: Set the Vercel CLI and monorepo minimum to Node.js 22 and align the workspace with Node.js 22 types. If a package now requires Node.js 22, upgrade Node before installing its next major release.

### Patch Changes

- Updated dependencies [9e9c9e6]
  - @vercel/oidc@6.0.0

## 0.1.9

### Patch Changes

- Updated dependencies [c17a688]
  - @vercel/oidc@5.1.0

## 0.1.8

### Patch Changes

- Updated dependencies [789ee22]
  - @vercel/oidc@5.0.2

## 0.1.7

### Patch Changes

- 298848c: Document that `getIntegrationToken` accepts `<product-alias>[/<env-var-prefix>]` as well as a resource ID, and the `ambiguous_resource` error.
- Updated dependencies [c8d09ae]
  - @vercel/oidc@5.0.1

## 0.1.6

### Patch Changes

- Updated dependencies [73e3c99]
  - @vercel/oidc@5.0.0

## 0.1.5

### Patch Changes

- a8283f7: `getIntegrationToken` mints through `POST /v1/integrations/resources/:resourceId/token`, served by the dedicated integration tokens service, instead of `/v1/integrations/marketplace/resources/:resourceId/token`. Tokens and errors are unchanged.

## 0.1.4

### Patch Changes

- @vercel/oidc@4.0.9

## 0.1.3

### Patch Changes

- @vercel/oidc@4.0.8

## 0.1.2

### Patch Changes

- 3595f0b: Send `Content-Type: application/json` when minting a resource token. Without it the API rejects the request with `415 Unsupported Media Type`.
- 8ee193f: Document `getIntegrationToken` as taking a Vercel resource ID only, and rename its first parameter to `resourceId`. The API no longer resolves an integration slug or `slug/prefix`.
  - @vercel/oidc@4.0.7

## 0.1.1

### Patch Changes

- @vercel/oidc@4.0.6

## 0.1.0

### Minor Changes

- ea8b1c7: Initial release of `@vercel/integrations`: `getIntegrationToken` mints a short-lived token for a Vercel Marketplace integration resource, authenticated with the deployment's OIDC token.
