---
'@vercel-internals/cli-core': patch
---

Commands that take a team member by username or email, such as `vercel teams members remove` and `vercel ai-gateway budgets set --user`, now find a member whose exact match is past the first 100 results of the member search. `vercel security vulnerabilities` and `vercel security scans` report a refused login as that, and no longer as a missing team role.
