import { describe, expect, it } from 'vitest';
import { commandsStructs } from '../../../../src/commands';
import type { Command } from '../../../../src/commands/help';
import { getRootHelpCommands } from '../../../../src/commands/root-help';
import { apiCommand } from '../../../../src/commands/api/command';
import api from '../../../../src/commands/help-command/api-endpoints.json';
import { parseArguments } from '../../../../src/util/get-args';
import { getFlagsSpecification } from '../../../../src/util/get-flags-specification';
import { getEndpoints } from '../../../../scripts/update-api-endpoints.mjs';
import {
  HELP_SEARCH_MAX_ENDPOINTS,
  HELP_SEARCH_MAX_RESULTS,
  getCommandDocuments,
  getEndpointCommand,
  getEndpointDocuments,
  queryTerms,
  searchCommands,
  searchCommandsAndEndpoints,
  searchDocuments,
  tokenize,
  type ApiEndpoint,
} from '../../../../src/commands/help-command/search';

// Made once: the tests below run more than a thousand searches.
const documents = getCommandDocuments(commandsStructs);

function search(query: string): string[] {
  return searchDocuments(documents, query).map(command =>
    command.path.join(' ')
  );
}

/** Every command in the tree, with whether help lists it. */
function allCommands() {
  const all: { path: string[]; command: Command; listed: boolean }[] = [];
  const visit = (command: Command, parents: string[], listed: boolean) => {
    const path = [...parents, command.name];
    const isListed = listed && !command.hidden;
    all.push({ path, command, listed: isListed });
    for (const subcommand of command.subcommands ?? []) {
      visit(subcommand, path, isListed);
    }
  };
  // A root command is listed when `vercel --help` has a row for it.
  const rootHelpNames = new Set(
    getRootHelpCommands(commandsStructs).flatMap(row => row.names)
  );
  for (const root of commandsStructs) {
    if ('description' in root) {
      visit(root as Command, [], rootHelpNames.has(root.name));
    }
  }
  return all;
}

describe('queryTerms', () => {
  it('drops stopwords and repeated words', () => {
    expect(
      queryTerms('How do I add a domain to my project, a domain?')
    ).toEqual(['add', 'domain', 'project']);
  });

  it('reads the prose forms of one-word commands', () => {
    expect(queryTerms('log in')).toEqual(['login']);
    expect(queryTerms('Sign Out')).toEqual(['logout']);
    expect(queryTerms('roll back production')).toEqual([
      'rollback',
      'production',
    ]);
    expect(queryTerms('who am i')).toEqual(['whoami']);
    expect(queryTerms('get rid of an env var')).toEqual([
      'remove',
      'environment',
      'variable',
    ]);
  });

  it('replaces `log in` only where it is the action', () => {
    expect(queryTerms('how do I log in')).toEqual(['login']);
    expect(queryTerms("can't log in")).toEqual(['login']);
    expect(queryTerms('log into vercel')).toEqual(['login']);
    expect(queryTerms('error log in preview')).toEqual([
      'error',
      'log',
      'preview',
    ]);
    expect(queryTerms('show the build log in production')).toEqual([
      'show',
      'build',
      'log',
      'production',
    ]);
  });

  it('joins an apostrophe to its word and drops single characters', () => {
    expect(queryTerms("what's my team's usage")).toEqual(['teams', 'usage']);
    expect(queryTerms('team\u2019s usage')).toEqual(['teams', 'usage']);
    expect(queryTerms('0 1 x y deploy')).toEqual(['deploy']);
  });

  it('keeps `get`, which is a command name and an alias', () => {
    expect(queryTerms('get a blob')).toEqual(['get', 'blob']);
    expect(queryTerms('get rid of a blob')).toEqual(['remove', 'blob']);
  });

  it('returns no terms for a query of stopwords and punctuation', () => {
    expect(queryTerms('how do I ... ?')).toEqual([]);
    expect(queryTerms('   ')).toEqual([]);
    expect(queryTerms('')).toEqual([]);
  });

  it('keeps at most 16 terms', () => {
    const query = Array.from({ length: 500 }, (_, i) => `word${i}`).join(' ');
    expect(queryTerms(query)).toHaveLength(16);
  });
});

describe('searchCommands on the command tree', () => {
  const commands = allCommands();
  const listed = commands.filter(command => command.listed);
  const unlisted = commands.filter(command => !command.listed);

  it('has listed and unlisted commands to test with', () => {
    expect(listed.length).toBeGreaterThan(400);
    expect(unlisted.length).toBeGreaterThan(20);
  });

  it('indexes exactly the commands that help lists', () => {
    expect(documents.map(document => document.path.join(' ')).sort()).toEqual(
      listed.map(command => command.path.join(' ')).sort()
    );
  });

  it('ranks every listed command first for its own path', () => {
    const misses = listed
      .map(command => command.path.join(' '))
      .filter(path => search(path)[0] !== path);
    expect(misses).toEqual([]);
  });

  it('finds every listed command by its own summary', () => {
    const misses = documents
      .filter(
        document =>
          !search(document.summary.slice(0, 200)).includes(
            document.path.join(' ')
          )
      )
      .map(document => document.path.join(' '));
    expect(misses).toEqual([]);
  });

  it('never returns a hidden command, for its path or its description', () => {
    const leaks: string[] = [];
    for (const { path, command } of unlisted) {
      for (const query of [path.join(' '), command.description.slice(0, 200)]) {
        if (search(query).includes(path.join(' '))) {
          leaks.push(path.join(' '));
        }
      }
    }
    expect(leaks).toEqual([]);
  });

  it('returns canonical paths that name a listed command', () => {
    const paths = new Set(listed.map(command => command.path.join(' ')));
    for (const query of ['env ls', 'domains rm', 'list projects', 'deploy']) {
      const matches = searchDocuments(documents, query);
      expect(matches.length, query).toBeGreaterThan(0);
      for (const match of matches) {
        expect(paths.has(match.path.join(' ')), match.path.join(' ')).toBe(
          true
        );
      }
    }
  });

  it('shows the summary that `vercel --help` shows for each root command', () => {
    const summaries = new Map(
      documents.map(document => [document.path.join(' '), document.summary])
    );
    const rows = getRootHelpCommands(commandsStructs).filter(
      // A shortcut row, such as `switch`, shows a subcommand.
      row => summaries.has(row.names[0])
    );
    expect(rows.length).toBeGreaterThan(70);
    for (const row of rows) {
      expect(summaries.get(row.names[0]), row.names[0]).toBe(
        row.description.replace(/ \[beta\]$/, '')
      );
    }
  });

  it('leaves the pointer to the help examples out of a summary', () => {
    const pointers = documents.filter(document =>
      /see examples below/i.test(document.summary)
    );
    expect(pointers.map(document => document.path.join(' '))).toEqual([]);
    expect(
      documents.find(document => document.path.join(' ') === 'env remove')
        ?.summary
    ).toBe('Remove an Environment Variable');
  });

  it('ranks every listed command first for each alias of its name', () => {
    const misses: string[] = [];
    let aliases = 0;
    for (const { path, command } of listed) {
      for (const alias of command.aliases) {
        // A one-letter alias, such as `i` for `install`, is not a search word.
        if (alias.length === 1) {
          continue;
        }
        aliases++;
        const query = [...path.slice(0, -1), alias].join(' ');
        if (search(query)[0] !== path.join(' ')) {
          misses.push(query);
        }
      }
    }
    expect(aliases).toBeGreaterThan(200);
    expect(misses).toEqual([]);
  });

  it('returns at most 10 commands', () => {
    expect(HELP_SEARCH_MAX_RESULTS).toBe(10);
    // Many more than 10 commands list something.
    expect(search('list')).toHaveLength(10);
    expect(searchCommands(commandsStructs, 'list')).toHaveLength(10);
  });

  it('makes its documents from the command tree', () => {
    expect(
      searchCommands(commandsStructs, 'add a domain').map(command =>
        command.path.join(' ')
      )
    ).toEqual(search('add a domain'));
  });

  it('returns the same order when the commands come in another order', () => {
    const reversed = [...documents].reverse();
    for (const query of ['list', 'add a domain', 'environment variable']) {
      expect(
        searchDocuments(reversed, query).map(command => command.path.join(' '))
      ).toEqual(search(query));
    }
  });

  // Tasks in the CLI's own words. The command must be in the first three:
  // a new command with a close summary can take the first place, and that
  // must not break this test.
  it.each([
    ['deploy to production', 'deploy'],
    ['redeploy a deployment', 'redeploy'],
    ['promote a deployment to production', 'promote'],
    ['list deployments', 'list'],
    ['add environment variable', 'env add'],
    ['list environment variables', 'env list'],
    ['remove environment variable', 'env remove'],
    ['run a command with project environment variables', 'env run'],
    ['link this folder to a project', 'link'],
    ['add a domain to my project', 'domains add'],
    ['domain price', 'domains price'],
    ['transfer a domain to vercel', 'domains transfer-in'],
    ['add dns record', 'dns add'],
    ['issue ssl certificate', 'certs issue'],
    ['create a project', 'project create'],
    ['list projects', 'project list'],
    ['rename project', 'project rename'],
    ['switch team', 'teams switch'],
    ['invite a team member', 'teams invite'],
    ['revoke token', 'tokens revoke'],
    ['create a feature flag', 'flags create'],
    ['add firewall rule', 'firewall rules add'],
    ['purge the cache', 'cache purge'],
    ['add a redirect', 'redirects add'],
    ['create a webhook', 'webhooks create'],
    ['disable telemetry', 'telemetry disable'],
    ['search the docs', 'docs search'],
    ['find a command', 'help search'],
    ['mount a drive snapshot', 'drives mount'],
    ['export a drive as a tar archive', 'drives export'],
    ['import a tar archive into a drive', 'drives import'],
    ['list files in a drive', 'drives files list'],
  ])('finds the command in the first three for the task %j', (query, expected) => {
    expect(search(query).slice(0, 3)).toContain(expected);
  });

  // Words that people use and the CLI does not.
  it.each([
    ['delete env var', 'env remove'],
    ['set an env var for preview', 'env add'],
    ['log in', 'login'],
    ['sign out', 'logout'],
    ['roll back production', 'rollback'],
    ['revert to previous deployment', 'rollback'],
    ['who am i logged in as', 'whoami'],
    ['turn on a flag', 'flags enable'],
    ['ship it', 'deploy'],
    ['how much does a domain cost', 'domains price'],
    ['get rid of a domain', 'domains remove'],
    ['list secrets', 'env list'],
  ])('finds the command in the first three for the plain words %j', (query, expected) => {
    expect(search(query).slice(0, 3)).toContain(expected);
  });

  it.each([
    ['deploymnet logs', 'logs'],
    ['domian add', 'domains add'],
    ['delte a domain', 'domains remove'],
    ['enviroment variable add', 'env add'],
  ])('reads a spelling mistake in %j', (query, expected) => {
    expect(search(query).slice(0, 3)).toContain(expected);
  });

  it('does not read a word that a command has as a misspelling of another word', () => {
    // `remote` is not `remove`, `attack` is not `attach`, and `production`
    // is not `protection`.
    const remoteCache = search('remote cache');
    expect(remoteCache[0]).toBe('cache');
    expect(remoteCache[0]).not.toBe('cache dangerously-delete');
    expect(search('we are under attack')[0]).toBe('firewall attack-mode');
    expect(search('attack').length).toBeGreaterThan(0);
    for (const path of search('attack')) {
      expect(path).toMatch(/^firewall attack-mode/);
    }
    expect(search('deploy my app to production')[0]).toBe('deploy');
    // Password Protection is bought with `project buy password-protection`.
    const passwordProtection = search('add password protection');
    expect(passwordProtection[0]).toMatch(/^project buy/);
    expect(passwordProtection.slice(0, 3)).toContain(
      'project buy password-protection'
    );
    expect(passwordProtection).toContain('project protection');
    expect(search('connector')).not.toContain('link');
  });

  it('reads a query with an apostrophe or a domain name', () => {
    expect(search("what's my team's usage")[0]).toBe('billing usage');
    expect(search('add example.com to my project').slice(0, 3)).toContain(
      'domains add'
    );
    expect(search('add example.com to my project')).not.toContain(
      'comments list'
    );
  });

  it('does not rank a command for a word that says nothing', () => {
    expect(search('my deployment is not working')).not.toContain('comments');
    expect(search('see env vars')[0]).toBe('env list');
    expect(search('see projects')[0]).toBe('project list');
  });

  it('does not rank `help search` first for the words of its own option', () => {
    // An option named `--usage` made `help search` the first result here,
    // because the search reads spend and cost as usage.
    expect(search('find how much I spent')[0]).toBe('billing usage');
    // An example with `--with-help` made it the first result for these.
    expect(search('show help for docs search')[0]).toBe('docs search');
    expect(search('show the help page')[0]).toBe('help');
    expect(search('help page')[0]).toBe('help');
    expect(search('search page')[0]).not.toBe('help search');
  });

  it('reads `get` as the alias of `inspect`', () => {
    expect(search('kms get')[0]).toBe('kms inspect');
    expect(search('blob get')[0]).toBe('blob get');
  });

  it('finds `login` and `logs` for the two meanings of log in', () => {
    expect(search('log into vercel')[0]).toBe('login');
    expect(search('how do I log in')[0]).toBe('login');
    expect(search('error log in preview')[0]).toBe('logs');
    expect(search('error log in preview')).not.toContain('login');
  });

  it('finds the command when the summary uses another registered word', () => {
    expect(search('delete a dns record')[0]).toBe('dns remove');
  });

  it('does not match one word to a different word that starts the same', () => {
    // `rest` is not `restore`, and `log` is not `login`.
    expect(search('rest')).not.toContain('routes restore');
    expect(search('log in')).not.toContain('logs');
  });

  it('ranks `deploy` above `deploy-hooks` for the word deploy', () => {
    const results = search('deploy');
    expect(results[0]).toBe('deploy');
    expect(search('deploy hooks')[0]).toBe('deploy-hooks');
  });

  it.each([
    'translate text to spanish',
    'convert a video to mp4',
    'compress photos into a zip',
    'list kubernetes pods in a namespace',
    // A generic verb, in any wording, with words that no command is about.
    'create a react component',
    'generate a react component',
    'make a sandwich',
    'provision a kubernetes cluster',
    'xyzzy',
    '0',
    '1',
    'i',
    'how do I',
    '',
    '   ',
    '!!!',
  ])('returns nothing for %j', query => {
    expect(search(query)).toEqual([]);
  });

  it('reads a query with odd characters as its words', () => {
    expect(search('ENV   Add!!')[0]).toBe('env add');
    expect(search('--prod deploy')[0]).toBe('deploy');
    expect(search('domains\tadd\n')[0]).toBe('domains add');
    // Control characters are not letters: the search reads what is left.
    expect(() => search('\u001b[31mdomains add\u001b[0m')).not.toThrow();
    expect(search('\u0000domains\u0007 add\u001b')[0]).toBe('domains add');
  });

  it('stays fast for a very long query', () => {
    const queries = [
      'a'.repeat(1_000_000),
      'log in '.repeat(150_000),
      ' '.repeat(1_000_000),
      Array.from({ length: 200_000 }, (_, i) => `w${i}`).join(' '),
      `${'-'.repeat(500_000)}deploy${'.'.repeat(500_000)}`,
    ];
    const start = Date.now();
    for (const query of queries) {
      searchDocuments(documents, query);
    }
    expect(Date.now() - start).toBeLessThan(5_000);
  });
});

describe('the list of API endpoints in the build', () => {
  const endpoints: ApiEndpoint[] = api.endpoints;

  it('has a method, a path, an ID, and a summary for each endpoint', () => {
    // `scripts/update-api-endpoints.mjs` writes the list.
    expect(endpoints.length).toBeGreaterThan(300);
    for (const endpoint of endpoints) {
      const name = `${endpoint.method} ${endpoint.path}`;
      expect(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], name).toContain(
        endpoint.method
      );
      expect(endpoint.path, name).toMatch(/^\/\S+$/);
      expect(endpoint.id, name).toMatch(/^\S+$/);
      expect(endpoint.summary.trim(), name).toBe(endpoint.summary);
      expect(endpoint.summary, name).not.toBe('');
      expect(endpoint.summary, name).not.toMatch(/\.$/);
      expect(endpoint.summary, name).not.toMatch(/deprecated/i);
      // A summary is one field of a row.
      expect(endpoint.summary, name).not.toMatch(/[\t\n\r]/);
      for (const field of endpoint.body ?? []) {
        expect(field.name, name).toMatch(/^[\w.-]+$/);
        expect(['string', 'number', 'boolean', 'json'], name).toContain(
          field.type ?? 'string'
        );
        // A value goes in the command as it is, so it is one plain word.
        expect(field.value ?? 'value', name).toMatch(/^[\w.-]+$/);
      }
    }
  });

  it('has each endpoint one time, in the order of path and method', () => {
    const keys = endpoints.map(
      endpoint => `${endpoint.path} ${endpoint.method}`
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toEqual([...keys].sort());
  });

  it('has only the newest version of each endpoint', () => {
    const versions = new Map<string, string[]>();
    for (const { method, path } of endpoints) {
      const key = `${method} ${path.replace(/^\/v\d+\//, '/')}`;
      versions.set(key, [...(versions.get(key) ?? []), path]);
    }
    expect([...versions.values()].filter(paths => paths.length > 1)).toEqual(
      []
    );
  });

  it('stays small in the build', () => {
    // The file is a part of the CLI that only `help search` loads.
    expect(JSON.stringify(api).length).toBeLessThan(150_000);
  });
});

describe('the script that writes the list of API endpoints', () => {
  const operation = (fields: object = {}) => ({
    operationId: 'operation',
    summary: 'Summary.',
    tags: ['things'],
    ...fields,
  });
  const jsonBody = (schema: object) => ({
    requestBody: { content: { 'application/json': { schema } } },
  });
  const list = (paths: object, schemas: object = {}) =>
    getEndpoints({ paths, components: { schemas } });

  it('reads the method, the path, the ID, the summary, and the tags', () => {
    expect(
      list({ '/v1/things': { get: operation(), post: operation() } })
    ).toEqual([
      {
        method: 'GET',
        path: '/v1/things',
        id: 'operation',
        summary: 'Summary',
        tags: ['things'],
      },
      {
        method: 'POST',
        path: '/v1/things',
        id: 'operation',
        summary: 'Summary',
        tags: ['things'],
      },
    ]);
  });

  it('leaves out an endpoint that is deprecated or has no summary', () => {
    expect(
      list({
        '/v1/a': { get: operation({ deprecated: true }) },
        '/v1/b': { get: operation({ summary: 'Get things (deprecated)' }) },
        '/v1/c': { get: operation({ summary: ' ' }) },
        '/v1/d': { get: operation() },
      }).map(endpoint => endpoint.path)
    ).toEqual(['/v1/d']);
  });

  it('keeps only the newest version of an endpoint', () => {
    expect(
      list({
        '/v2/things': { get: operation(), post: operation() },
        '/v10/things': { get: operation() },
        '/v9/things/{id}': { get: operation() },
        '/things': { get: operation() },
      }).map(endpoint => `${endpoint.method} ${endpoint.path}`)
    ).toEqual([
      'GET /things',
      'GET /v10/things',
      'POST /v2/things',
      'GET /v9/things/{id}',
    ]);
  });

  it('reads the required query parameters, without the ones of --scope', () => {
    const [endpoint] = list({
      '/v1/things': {
        parameters: [{ name: 'kind', in: 'query', required: true }],
        get: operation({
          parameters: [
            { name: 'teamId', in: 'query', required: true },
            { name: 'slug', in: 'query', required: true },
            { name: 'limit', in: 'query' },
            { name: 'since', in: 'query', required: true },
            { name: 'id', in: 'path', required: true },
          ],
        }),
      },
    });
    expect(endpoint.query).toEqual(['kind', 'since']);
  });

  it('reads the required fields of the body, with the type of each', () => {
    const [endpoint] = list(
      {
        '/v1/things': {
          post: operation(jsonBody({ $ref: '#/components/schemas/Thing' })),
        },
      },
      {
        Thing: {
          allOf: [
            { $ref: '#/components/schemas/Named' },
            {
              type: 'object',
              properties: {
                count: { type: 'integer' },
                enabled: { type: ['boolean', 'null'] },
                labels: { type: 'array', items: { type: 'string' } },
                owner: { $ref: '#/components/schemas/Owner' },
                note: { type: 'string' },
              },
              required: ['count', 'enabled', 'labels', 'owner'],
            },
          ],
        },
        Named: {
          type: 'object',
          properties: { name: { type: 'string' } },
          required: ['name'],
        },
        Owner: { type: 'object', properties: { id: { type: 'string' } } },
      }
    );
    expect(endpoint.body).toEqual([
      { name: 'name' },
      { name: 'count', type: 'number' },
      { name: 'enabled', type: 'boolean' },
      { name: 'labels', type: 'json' },
      { name: 'owner', type: 'json' },
    ]);
  });

  it('reads the fields of the alternative that requires the fewest fields', () => {
    const [endpoint] = list({
      '/v1/things': {
        post: operation(
          jsonBody({
            type: 'object',
            properties: { role: { type: 'string' } },
            // `secret` is required, and no property has its name.
            required: ['role', 'secret'],
            oneOf: [
              { type: 'array', items: { type: 'string' } },
              {
                type: 'object',
                properties: {
                  uid: { type: 'string' },
                  note: { type: 'string' },
                },
                required: ['uid', 'note'],
              },
              {
                type: 'object',
                properties: { email: { type: 'string' } },
                required: ['email'],
              },
            ],
          })
        ),
      },
    });
    expect(endpoint.body).toEqual([
      { name: 'role' },
      { name: 'secret', type: 'json' },
      { name: 'email' },
    ]);
  });

  it('reads an alternative that has alternatives', () => {
    const [endpoint] = list({
      '/v1/things': {
        post: operation(
          jsonBody({
            oneOf: [
              {
                type: 'object',
                properties: {
                  key: { type: 'string' },
                  target: { type: 'array', items: { type: 'string' } },
                  customIds: { type: 'array', items: { type: 'string' } },
                },
                required: ['key'],
                anyOf: [{ required: ['target'] }, { required: ['customIds'] }],
              },
              { type: 'array', items: { type: 'object' } },
            ],
          })
        ),
      },
    });
    expect(endpoint.body).toEqual([
      { name: 'key' },
      { name: 'target', type: 'json' },
    ]);
  });

  it('reads the type of a field from its alternatives', () => {
    const [endpoint] = list({
      '/v1/things': {
        post: operation(
          jsonBody({
            type: 'object',
            properties: {
              // An object or an array: JSON.
              data: { oneOf: [{ type: 'object' }, { type: 'array' }] },
              // A string is one of the alternatives.
              label: { anyOf: [{ type: 'string' }, { type: 'number' }] },
              // No type at all: a string is valid JSON text too.
              anything: {},
            },
            required: ['data', 'label', 'anything'],
          })
        ),
      },
    });
    expect(endpoint.body).toEqual([
      { name: 'data', type: 'json' },
      { name: 'label' },
      { name: 'anything', type: 'json' },
    ]);
  });

  it('reads the value of a field that has only one', () => {
    const [endpoint] = list({
      '/v1/things': {
        post: operation(
          jsonBody({
            oneOf: [
              {
                type: 'object',
                properties: {
                  type: { type: 'string', enum: ['A'] },
                  action: { const: 'enable' },
                  kind: { type: 'string', enum: ['x', 'y'] },
                },
                required: ['type', 'action', 'kind'],
              },
            ],
          })
        ),
      },
    });
    expect(endpoint.body).toEqual([
      { name: 'type', value: 'A' },
      { name: 'action', value: 'enable' },
      { name: 'kind' },
    ]);
  });

  it('leaves out a body that `vercel api` cannot send', () => {
    // `vercel api` sends an object of fields. It cannot send an array or a
    // body that is not JSON.
    const endpoints = list({
      '/v1/array': {
        post: operation(jsonBody({ type: 'array', items: { type: 'object' } })),
      },
      '/v1/arrays-only': {
        post: operation(
          jsonBody({ oneOf: [{ type: 'array' }, { type: 'array' }] })
        ),
      },
      '/v1/binary': {
        post: operation({
          requestBody: { content: { 'application/octet-stream': {} } },
        }),
      },
      '/v1/none': { post: operation() },
    });
    expect(endpoints.map(endpoint => endpoint.path)).toEqual(['/v1/none']);
    expect(endpoints[0]).not.toHaveProperty('body');
  });
});

describe('getEndpointCommand', () => {
  const endpoint = {
    id: 'operation',
    summary: 'Summary',
    tags: [],
  };

  it('makes the `vercel api` command, with a placeholder for each required input', () => {
    expect(
      getEndpointCommand({ ...endpoint, method: 'GET', path: '/v2/user' })
    ).toEqual(['api', '/v2/user']);
    expect(
      getEndpointCommand({
        ...endpoint,
        method: 'DELETE',
        path: '/v1/webhooks/{id}',
      })
    ).toEqual(['api', '/v1/webhooks/<ID>', '--method', 'DELETE']);
    expect(
      getEndpointCommand({
        ...endpoint,
        method: 'GET',
        path: '/v1/items',
        query: ['scopeType', 'from'],
      })
    ).toEqual(['api', '/v1/items?scopeType=<SCOPE_TYPE>&from=<FROM>']);
  });

  it('sends a string as it is, and reads a number, a boolean, and JSON', () => {
    expect(
      getEndpointCommand({
        ...endpoint,
        method: 'POST',
        path: '/v1/access-groups/{accessGroupIdOrName}/projects',
        body: [
          { name: 'role' },
          { name: 'projectId', type: 'string' },
          { name: 'limitAmount', type: 'number' },
          { name: 'enabled', type: 'boolean' },
          { name: 'domains', type: 'json' },
        ],
      })
    ).toEqual([
      'api',
      '/v1/access-groups/<ACCESS_GROUP_ID_OR_NAME>/projects',
      '--method',
      'POST',
      // `--field name=123` sends a number, and `--field name=@x` reads a file.
      '--raw-field',
      'role=<ROLE>',
      '--raw-field',
      'projectId=<PROJECT_ID>',
      '--field',
      'limitAmount=<LIMIT_AMOUNT>',
      '--field',
      'enabled=<ENABLED>',
      '--field',
      'domains=<JSON>',
    ]);
  });

  it('prints the value of a field that has only one', () => {
    expect(
      getEndpointCommand({
        ...endpoint,
        method: 'POST',
        path: '/v2/domains/{domain}/records',
        body: [{ name: 'type', value: 'CNAME' }, { name: 'name' }],
      })
    ).toEqual([
      'api',
      '/v2/domains/<DOMAIN>/records',
      '--method',
      'POST',
      '--raw-field',
      'type=CNAME',
      '--raw-field',
      'name=<NAME>',
    ]);
  });

  it('gives two inputs with the same name two placeholders', () => {
    expect(
      getEndpointCommand({
        ...endpoint,
        method: 'POST',
        path: '/v1/drives/{name}/fork',
        body: [{ name: 'name' }],
      })
    ).toEqual([
      'api',
      '/v1/drives/<NAME>/fork',
      '--method',
      'POST',
      '--raw-field',
      'name=<NAME_2>',
    ]);
  });

  it('makes a command that `vercel api` parses, for each endpoint in the build', () => {
    const specification = getFlagsSpecification(apiCommand.options);
    for (const endpoint of api.endpoints as ApiEndpoint[]) {
      const [command, ...words] = getEndpointCommand(endpoint);
      const name = `${endpoint.method} ${endpoint.path}`;
      expect(command, name).toBe('api');
      expect(words.join(' '), name).not.toMatch(/[{}]/);
      // Each option has its long name, and the parser of `vercel api` reads
      // the same method, endpoint, and fields.
      expect(
        words.filter(word => /^-[^-]/.test(word)),
        name
      ).toEqual([]);
      const { args, flags } = parseArguments(words, specification);
      expect(args, name).toHaveLength(1);
      // The endpoint is the path, with a placeholder for each parameter,
      // and the required query parameters.
      const [path, query = ''] = args[0].split('?');
      expect(path.replace(/<[A-Z0-9_]+>/g, '{}'), name).toBe(
        endpoint.path.replace(/\{[^}]+\}/g, '{}')
      );
      expect(
        query.split('&').flatMap(pair => (pair ? [pair.split('=')[0]] : [])),
        name
      ).toEqual(endpoint.query ?? []);
      expect(flags['--method'] ?? 'GET', name).toBe(endpoint.method);
      const fields = [
        ...(flags['--raw-field'] ?? []),
        ...(flags['--field'] ?? []),
      ].map(field => field.split('=')[0]);
      expect(fields.sort(), name).toEqual(
        (endpoint.body ?? []).map(field => field.name).sort()
      );
      expect(flags['--input'], name).toBeUndefined();
    }
  });
});

describe('searchCommandsAndEndpoints', () => {
  const endpointDocuments = getEndpointDocuments(api.endpoints);
  const searchAll = (query: string) => {
    const results = searchCommandsAndEndpoints(
      documents,
      endpointDocuments,
      query
    );
    return {
      commands: results.commands.map(command => command.path.join(' ')),
      endpoints: results.endpoints.map(command => command.path.join(' ')),
    };
  };

  it('finds an endpoint by the words of its summary', () => {
    // Some endpoints have the same summary as another one.
    const counts = new Map<string, number>();
    for (const { summary } of api.endpoints) {
      counts.set(summary, (counts.get(summary) ?? 0) + 1);
    }
    let total = 0;
    let first = 0;
    let found = 0;
    api.endpoints.forEach((endpoint, index) => {
      if (counts.get(endpoint.summary) !== 1) {
        return;
      }
      total++;
      const own = endpointDocuments[index].path.join(' ');
      // The search with the commands too, which is what a caller gets.
      const { endpoints } = searchAll(endpoint.summary);
      if (endpoints[0] === own) {
        first++;
      }
      if (endpoints.includes(own)) {
        found++;
      }
    });
    expect(total).toBeGreaterThan(300);
    // The endpoint is in the results, and it is the first endpoint for most.
    expect(found / total).toBeGreaterThan(0.97);
    expect(first / total).toBeGreaterThan(0.9);
  });

  it('finds an endpoint when the query has words that no endpoint has', () => {
    // A caller says more than the task. Those words do not hide the endpoint.
    for (const [query, endpoint] of [
      [
        'cancel a deployment that is currently building',
        /^api \/v\d+\/deployments\/<ID>\/cancel --method PATCH$/,
      ],
      [
        'cancel the running build of my deployment',
        /^api \/v\d+\/deployments\/<ID>\/cancel --method PATCH$/,
      ],
      [
        'create an access group for my team using the rest api',
        /^api \/v\d+\/access-groups --method POST --raw-field name=<NAME>$/,
      ],
    ] as const) {
      expect(
        searchAll(query).endpoints.some(path => endpoint.test(path)),
        query
      ).toBe(true);
    }
  });

  it('finds an endpoint by its operation ID', () => {
    const { commands, endpoints } = searchAll('listAccessGroups');
    expect(commands).toEqual([]);
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]).toMatch(/^api \/v\d+\/access-groups$/);
  });

  it('returns at most 5 endpoints', () => {
    expect(HELP_SEARCH_MAX_ENDPOINTS).toBe(5);
    for (const query of ['list', 'create', 'project', 'add a domain']) {
      expect(searchAll(query).endpoints.length, query).toBeLessThanOrEqual(5);
    }
    expect(searchAll('project').endpoints).toHaveLength(5);
  });

  it('puts the endpoint that the query names before the ones below it', () => {
    // `Create an access group project` has each word too, and it is below
    // the access group.
    expect(searchAll('create an access group').endpoints[0]).toMatch(
      /^api \/v\d+\/access-groups --method POST --raw-field name=<NAME>$/
    );
    expect(searchAll('list deployments').endpoints[0]).toMatch(
      /^api \/v\d+\/deployments$/
    );
    expect(searchAll('delete a project').endpoints[0]).toMatch(
      /^api \/v\d+\/projects\/<ID_OR_NAME> --method DELETE$/
    );
  });

  it('adds no endpoint that is about fewer words of the query than the best command', () => {
    // These tasks are local, and the API has endpoints with one of the words.
    for (const [query, command] of [
      ['switch team', 'teams switch'],
      ['run the dev server', 'dev'],
    ]) {
      const results = searchAll(query);
      expect(results.commands[0], query).toBe(command);
      expect(results.endpoints, query).toEqual([]);
    }
  });

  it('keeps the command for a task first, and adds the endpoints for the task', () => {
    for (const [query, command, endpoint] of [
      [
        'promote a deployment to production',
        'promote',
        /^api \/v\d+\/projects\/<PROJECT_ID>\/promote\/<DEPLOYMENT_ID> --method POST$/,
      ],
      [
        'create an environment variable for a project',
        'env add',
        /^api \/v\d+\/projects\/<ID_OR_NAME>\/env --method POST --raw-field key=<KEY> --raw-field value=<VALUE> --raw-field type=<TYPE> --field target=<JSON>$/,
      ],
      [
        'add a domain',
        'domains add',
        /^api \/v\d+\/domains --method POST --raw-field name=<NAME>$/,
      ],
    ] as const) {
      const results = searchAll(query);
      expect(results.commands[0], query).toBe(command);
      expect(
        results.endpoints.some(path => endpoint.test(path)),
        query
      ).toBe(true);
    }
  });

  it.each([
    'translate text to spanish',
    'convert a video to mp4',
    'compress photos into a zip',
    // A generic verb is generic for the endpoints too.
    'create a react component',
    'generate a react component',
    'make a sandwich',
    'delete unicorns',
    'provision a kubernetes cluster',
    'xyzzy',
    'how do I',
    '',
  ])('returns no command and no endpoint for %j', query => {
    expect(searchAll(query)).toEqual({ commands: [], endpoints: [] });
  });
});

describe('tokenize', () => {
  it('splits on everything that is not a letter or a digit', () => {
    expect(tokenize('AI-Gateway api_keys: create/2')).toEqual([
      'ai',
      'gateway',
      'api',
      'keys',
      'create',
      '2',
    ]);
  });
});
