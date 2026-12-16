import { z } from 'zod';

/**
 * The result of `vercel help search --json`: the guaranteed fields and their
 * types. `path` is the canonical command path without the CLI name, one
 * element for each word, as in `["env", "add"]`.
 *
 * An API endpoint is an entry of `commands` too. Its `path` has the words of
 * the `vercel api` command that calls it, as in `["api", "/v2/user"]`, with a
 * placeholder such as `<ID>` for each input that the caller gives. The words
 * are arguments: a path with a query string needs quotes in a shell.
 *
 * The command does not load this module when it runs: it uses only the type.
 * The tests check each result against the schema, so the schema library
 * stays out of the CLI's start.
 */
export const helpSearchResultSchema = z.object({
  commands: z.array(
    z.object({
      path: z.array(z.string()),
      summary: z.string(),
      /**
       * With `--with-help`, the help page of the first command, as plain
       * text at 80 columns: the page that `vercel <path> --help` prints from
       * the command metadata. It is `null` for a command that another
       * program runs (`vercel sandbox`), which has no page here: `next` then
       * has the command that prints its help.
       */
      help: z.string().nullable().optional(),
    })
  ),
  next: z
    .array(
      z.object({
        command: z.string(),
        argv: z.array(z.string()),
        when: z.string().optional(),
      })
    )
    .optional(),
});

export type HelpSearchResult = z.infer<typeof helpSearchResultSchema>;

/**
 * `vercel/help.json`, which the build writes to the vercel package: every
 * command that help lists and each of its subcommands that is not hidden,
 * with the entry shape of `vercel help search --json`. Each command has `help`: its page as plain text at 80 columns, or
 * `null` for a command that another program runs (`vercel sandbox`), whose
 * help `vercel <path> --help` prints.
 *
 * Only these fields are guaranteed. Fields can be added beside them later.
 */
export const helpDocumentSchema = z.object({
  commands: z.array(
    z.object({
      path: z.array(z.string()),
      summary: z.string(),
      help: z.string().nullable(),
    })
  ),
});

export type HelpDocument = z.infer<typeof helpDocumentSchema>;
