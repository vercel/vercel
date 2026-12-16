---
'@vercel-internals/cli-core': minor
'@vercel/cli-config': minor
---

`vercel login` and `vercel signup` now make a DPoP login when the Vercel API asks for one in its login response. Vercel turns this on in stages, so most logins do not change yet. Such a login is saved next to the login in `auth.json`. That login stays for the tools that read it when it is a login of the same user; a login of another user is logged out. Later commands use the DPoP login without `__VERCEL_FF_DPOP`. `vercel logout` logs out both logins, and a later normal login replaces both. `__VERCEL_FF_DPOP=1` still forces a DPoP login, and `__VERCEL_FF_DPOP=0` now makes a command ignore the request and use the login in `auth.json`. `@vercel/cli-config` gets the optional global config field `dpopLogin`, which marks a machine with such a login.
