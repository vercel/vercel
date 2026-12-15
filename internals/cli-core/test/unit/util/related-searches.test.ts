import { afterEach, describe, expect, it, vi } from 'vitest';
import { searchSubcommand as docsSearch } from '../../../src/commands/docs/command';
import { searchSubcommand as kbSearch } from '../../../src/commands/kb/command';
import { searchCommand as templatesSearch } from '../../../src/commands/templates/command';
import { parseArguments } from '../../../src/util/get-args';
import { getFlagsSpecification } from '../../../src/util/get-flags-specification';
import {
  relatedSearches,
  type ContentCommand,
} from '../../../src/util/related-searches';
import { client } from '../../mocks/client';

const SEARCH_COMMANDS = {
  docs: docsSearch,
  kb: kbSearch,
  templates: templatesSearch,
};
const COMMANDS = Object.keys(SEARCH_COMMANDS) as ContentCommand[];

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('relatedSearches', () => {
  it.each(COMMANDS)('offers the two searches other than %s', from => {
    client.setArgv(from, 'search', 'rewrites');
    expect(
      relatedSearches(client, from, 'rewrites').map(step => step.argv?.[1])
    ).toEqual(COMMANDS.filter(command => command !== from));
  });

  it.each([
    'rewrites',
    'AI agent',
    "it's $HOME; `x`",
    'a'.repeat(200),
  ])('suggests commands the target search accepts for %j', query => {
    for (const from of COMMANDS) {
      client.setArgv(from, 'search', query);
      for (const step of relatedSearches(client, from, query)) {
        const [, command, ...rest] = step.argv ?? [];
        const parsed = parseArguments(
          [command, ...rest],
          getFlagsSpecification(
            SEARCH_COMMANDS[command as ContentCommand].options
          )
        );
        // One positional, which `templates search` requires.
        expect(parsed.args).toEqual([command, 'search', query]);
      }
    }
  });

  it.each([
    undefined,
    '',
    '   ',
    '--limit',
    'a'.repeat(201),
  ])('uses a placeholder instead of the query %j', query => {
    client.setArgv('kb');
    expect(
      relatedSearches(client, 'kb', query).map(step => step.command)
    ).toEqual([
      'vercel docs search <query>',
      'vercel templates search <query>',
    ]);
  });

  it('keeps the global options the user passed', () => {
    client.setArgv('docs', 'search', 'rewrites', '--cwd', '/tmp/acme');
    expect(
      relatedSearches(client, 'docs', 'rewrites').map(step => step.command)
    ).toEqual([
      'vercel kb search rewrites --cwd /tmp/acme',
      'vercel templates search rewrites --cwd /tmp/acme',
    ]);
  });

  it('offers nothing when guidance is off', () => {
    vi.stubEnv('VERCEL_GUIDANCE_DISABLED', '1');
    client.setArgv('kb');
    expect(relatedSearches(client, 'kb')).toEqual([]);
  });
});
