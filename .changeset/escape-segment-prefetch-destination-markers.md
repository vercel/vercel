---
'@vercel/next': patch
---

Escape literal dynamic segment markers in prefetch segment destinations so App Router parameters named `host` or `wildcard` are not treated as routing placeholders.
