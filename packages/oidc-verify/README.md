# `@vercel/oidc-verify`

Verify Vercel OIDC tokens against Vercel's remote JWKS.

## Usage

```typescript
import { verifyVercelOidcToken } from '@vercel/oidc-verify';

const { payload } = await verifyVercelOidcToken(token, {
  audience: 'https://oidc.vercel.com/my-team',
});
```

## API

### `verifyVercelOidcToken(token, options?)`

Verifies the token signature and checks these claims:

- `iss` must be `https://oidc.vercel.com` or start with `https://oidc.vercel.com/`
- `project_id` must match `projectId` (default: `process.env.VERCEL_PROJECT_ID`)
- `environment` must match `environment` (default: `process.env.VERCEL_TARGET_ENV || process.env.VERCEL_ENV`)
- `owner_id` must match `ownerId` when set
- a token with an `act` claim (exchanged for another recipient) is rejected unless a non-empty `audience` is passed

Pass `'*'` for `projectId` or `environment` to allow any value. When `projectId` is `'*'`, `ownerId` is required. Pass `ownerId: '*'` together with `audience` to allow any owner; check `owner_id` yourself in that case. Other options go to `jose`'s `jwtVerify`.

This function moved from `@vercel/oidc` in v5.
