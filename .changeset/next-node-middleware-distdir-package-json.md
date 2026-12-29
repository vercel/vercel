---
'@vercel/next': patch
---

Include `<distDir>/package.json` in Node middleware functions when present so Node treats CJS middleware outputs as CommonJS in `"type": "module"` projects.
