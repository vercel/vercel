---
'@vercel-internals/cli-core': patch
---

After `vercel upgrade` installs a version for a global npm, pnpm, Yarn or Bun install, the CLI recommends the install with curl and prints its command. The CLI installs nothing.
