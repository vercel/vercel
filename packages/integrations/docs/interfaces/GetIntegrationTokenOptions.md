[**@vercel/integrations**](../README.md)

---

# Interface: GetIntegrationTokenOptions

Options for [getIntegrationToken](../functions/getIntegrationToken.md).

## Properties

### role?

> `optional` **role?**: `string`

One of the roles the resource defines. Defaults to the resource's default
role. Requesting a role the resource doesn't define fails with
`invalid_role`.

---

### teamId?

> `optional` **teamId?**: `string`

The Vercel team that owns the resource. Pass it with a team member's
`vercelToken`.

---

### vercelToken?

> `optional` **vercelToken?**: `string`

A Vercel token to authenticate with. When omitted, the deployment's OIDC
token is fetched automatically via `@vercel/oidc`. Pass a project's OIDC
token to mint as that project, or a team member's Vercel access token to
mint as that member, for a resource that doesn't need to be connected to a
project.
