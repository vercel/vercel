---
'@vercel-internals/cli-core': minor
---

`vercel domains add <domain> <project> --force` now moves the domain from its other project in one request, instead of removing it there and adding it again. When the move is refused, nothing changes and the domain keeps serving from its project. Before, a refused add (such as the Hobby limit of 50 domains per project) left the domain on no project.

Taking a domain from another project now needs an approval that names the domain, `--confirm-name <DOMAIN>`. A terminal shows what moves and asks. Agents without `--confirm-name` get `confirmation_required` (exit `2`) with the command to run once the user approves. Scripts without a terminal still move the domain, with a warning that they will need `--confirm-name` in the next major version.

A domain that redirects to another domain can't be moved on its own. The command now says so and names the domain to move instead; domains that redirect to it move with it.
