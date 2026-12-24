import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import { commandsStructs } from '../../../../src/commands';
import { help as renderRootHelp } from '../../../../src/help';
import { getRootHelpCommands } from '../../../../src/commands/root-help';
import { createHelpTheme } from '../../../../src/util/output/help-theme';
import help from '../../../../src/commands/help-command';
import { getHelpPage } from '../../../../src/commands/help-command/help-pages';
import { getCommandDocuments } from '../../../../src/commands/help-command/search';
import { printCommandHelp } from '../../../../src/commands/print-command-help';
import { searchSubcommand } from '../../../../src/commands/help-command/command';
import { helpSearchResultSchema } from '../../../../src/commands/help-command/result';
import { client } from '../../../mocks/client';

// A list of endpoints that are not in the API, so that these tests do not
// change when the list in the build does. The queries of the other tests
// match none of them.
vi.mock('../../../../src/commands/help-command/api-endpoints.json', () => ({
  default: {
    endpoints: [
      {
        method: 'GET',
        path: '/v1/zebras',
        id: 'countZebras',
        summary: 'Count the zebras',
        tags: ['zebras'],
        query: ['herd'],
      },
      {
        method: 'POST',
        path: '/v1/zebras/{zebraId}/groom',
        id: 'groomZebra',
        summary: 'Groom a zebra',
        tags: ['zebras'],
        body: [{ name: 'brush' }],
      },
    ],
  },
}));

function stderrJson() {
  const lines = client.stderr.getFullOutput().trim().split('\n');
  return JSON.parse(lines[lines.length - 1]);
}

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  fetchSpy = vi.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  // The search reads command metadata only.
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe('help search', () => {
  describe('human output', () => {
    it('prints aligned commands and summaries on a terminal', async () => {
      client.setArgv('help', 'search', 'add a domain');
      expect(await help(client)).toBe(0);

      const lines = client.stdout.getFullOutput().trimEnd().split('\n');
      expect(lines[0]).toMatch(/^ {2}Command +Summary$/);
      expect(lines[1]).toMatch(/^ {2}vercel domains add {2,}\S/);
      // Each line is a command with its summary, or the rest of a summary
      // under the summary column.
      const summaryColumn = lines[0].indexOf('Summary');
      const commands = lines.slice(1).filter(line => /^ {2}\S/.test(line));
      expect(commands.length).toBeGreaterThan(0);
      expect(commands.length).toBeLessThanOrEqual(10);
      for (const line of lines.slice(1)) {
        if (/^ {2}\S/.test(line)) {
          expect(line).toMatch(/^ {2}vercel \S/);
          expect(line[summaryColumn]).toMatch(/\S/);
        } else {
          expect(line.slice(0, summaryColumn)).toMatch(/^ +$/);
          expect(line[summaryColumn]).toMatch(/\S/);
        }
        expect(line).not.toMatch(/\s$/);
      }
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('prints tab-separated rows with a header when stdout is not a terminal', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain');
      expect(await help(client)).toBe(0);

      const lines = client.stdout.getFullOutput().trimEnd().split('\n');
      expect(lines[0]).toBe('Command\tSummary');
      const [command, summary, ...rest] = lines[1].split('\t');
      expect(command).toBe('vercel domains add');
      expect(summary).not.toBe('');
      expect(rest).toEqual([]);
      for (const line of lines) {
        expect(line.split('\t')).toHaveLength(2);
        expect(line).not.toMatch(/\u001b/);
      }
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('reads several words as one query', async () => {
      client.setArgv('help', 'search', 'add a domain');
      await help(client);
      const quoted = client.stdout.getFullOutput();

      client.reset();
      client.setArgv('help', 'search', 'add', 'a', 'domain');
      await help(client);
      expect(client.stdout.getFullOutput()).toBe(quoted);
    });

    it('wraps a long summary and never cuts it', async () => {
      // The command with the longest summary. A command is the first result
      // for its own path, so the order of the other results does not matter.
      const { path } = [...getCommandDocuments(commandsStructs)].sort(
        (a, b) => b.summary.length - a.summary.length
      )[0];
      const query = path.join(' ');
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', query);
      await help(client);
      const [command, expected] = client.stdout
        .getFullOutput()
        .split('\n')[1]
        .split('\t');
      expect(command).toBe(`vercel ${query}`);
      // The summary is longer than the terminal, so it must wrap.
      expect(expected.length).toBeGreaterThan(100);

      client.reset();
      vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(100);
      client.setArgv('help', 'search', query);
      expect(await help(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      const lines = stdout.trimEnd().split('\n');
      expect(stdout).not.toContain('…');
      for (const line of lines) {
        expect(line.length).toBeLessThanOrEqual(100);
      }
      expect(lines[0]).toMatch(/^ {2}Command +Summary$/);
      expect(lines[1].startsWith(`  ${command} `)).toBe(true);
      const summaryColumn = lines[0].indexOf('Summary');
      const summary = [lines[1].slice(summaryColumn)];
      for (const line of lines.slice(2)) {
        if (/^ {2}\S/.test(line)) {
          break;
        }
        summary.push(line.trim());
      }
      expect(summary.length).toBeGreaterThan(1);
      expect(summary.join(' ')).toBe(expected);
    });

    it('prints the same summaries at every terminal width', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain');
      await help(client);
      const expected = client.stdout
        .getFullOutput()
        .trimEnd()
        .split('\n')
        .slice(1)
        .map(line => line.split('\t').join(' '));

      for (const columns of [40, 60, 80, 120, 200]) {
        client.reset();
        vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(columns);
        client.setArgv('help', 'search', 'add a domain');
        expect(await help(client)).toBe(0);
        const stdout = client.stdout.getFullOutput();
        expect(stdout, String(columns)).not.toContain('…');
        // Without the header and the layout, the text is the same.
        const text = stdout
          .trimEnd()
          .split('\n')
          .map(line => line.trim())
          .join(' ')
          .replace(/ +/g, ' ')
          .replace(/^Command Summary /, '');
        expect(text, String(columns)).toBe(
          expected.join(' ').replace(/ +/g, ' ')
        );
      }
    });

    it('puts the summary below the command on a narrow terminal', async () => {
      vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(40);
      client.setArgv('help', 'search', 'firewall system bypass add');
      expect(await help(client)).toBe(0);

      const lines = client.stdout.getFullOutput().trimEnd().split('\n');
      expect(lines.slice(0, 2)).toEqual(['  Command', '    Summary']);
      const command = lines.indexOf('  vercel firewall system-bypass add');
      expect(command).toBeGreaterThan(1);
      expect(lines[command + 1]).toMatch(/^ {4}\S/);
      for (const line of lines) {
        expect(line).not.toContain('…');
        expect(line.length).toBeLessThanOrEqual(40);
      }
    });

    it('gives an agent the same human output without --json', async () => {
      client.setArgv('help', 'search', 'add a domain');
      await help(client);
      const person = client.stdout.getFullOutput();

      client.reset();
      client.isAgent = true;
      client.nonInteractive = true;
      client.setArgv('help', 'search', 'add a domain');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(person);
    });
  });

  describe('beta commands', () => {
    it('marks a beta command in the list, as help does', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'billing budgets list');
      expect(await help(client)).toBe(0);
      const lines = client.stdout.getFullOutput().trimEnd().split('\n');
      // `billing budgets` is beta, and `kms` is a beta group.
      expect(lines[1]).toMatch(/^vercel billing budgets list\t.+ \[beta\]$/);

      // On a terminal, the mark is at the end of the summary, which can wrap.
      client.reset();
      client.setArgv('help', 'search', 'kms create');
      expect(await help(client)).toBe(0);
      const rows = stripAnsi(client.stdout.getFullOutput())
        .trimEnd()
        .split('\n  vercel ');
      expect(rows[1]).toMatch(/^kms create {2,}[\s\S]+ \[beta\]$/);

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).not.toContain('[beta]');
    });

    it('keeps the summary in JSON as the metadata has it', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'billing budgets list', '--json');
      expect(await help(client)).toBe(0);
      const { commands } = JSON.parse(client.stdout.getFullOutput());
      expect(commands[0].path).toEqual(['billing', 'budgets', 'list']);
      expect(commands[0].summary).not.toContain('[beta]');
    });
  });

  describe('API endpoints', () => {
    const groom =
      'vercel api /v1/zebras/<ZEBRA_ID>/groom --method POST --raw-field brush=<BRUSH>';
    const commandsOf = () =>
      client.stdout
        .getFullOutput()
        .trimEnd()
        .split('\n')
        .slice(1)
        .map(line => line.split('\t')[0]);

    it('prints an endpoint as the `vercel api` command that calls it', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'groom a zebra');
      expect(await help(client)).toBe(0);
      // A placeholder is in the place of each input that the call must have.
      expect(client.stdout.getFullOutput()).toBe(
        `Command\tSummary\n${groom}\tGroom a zebra\n`
      );
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('puts a word in quotes when a shell reads its characters', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'count zebras');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput().split('\n')).toContain(
        'vercel api "/v1/zebras?herd=<HERD>"\tCount the zebras'
      );
    });

    it('puts the endpoints after the commands', async () => {
      // `domains` is a command with one word of the query. An endpoint has
      // the two other words, which is more than half of them.
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'groom', 'zebra', 'domains');
      expect(await help(client)).toBe(0);
      const commands = commandsOf();
      expect(commands[0]).toBe('vercel domains');
      const firstEndpoint = commands.findIndex(command =>
        command.startsWith('vercel api ')
      );
      expect(firstEndpoint).toBeGreaterThan(0);
      // Each row after the first endpoint is an endpoint. The other endpoint
      // has one word of three, so it is not a result.
      expect(commands.slice(firstEndpoint)).toEqual([groom]);
    });

    it('prints no endpoint that has fewer words of the query than the best command', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add', 'a', 'domain', 'zebra');
      expect(await help(client)).toBe(0);
      const commands = commandsOf();
      // `vercel domains add` has two of the words, and an endpoint has one.
      expect(commands[0]).toBe('vercel domains add');
      expect(commands.join('\n')).not.toContain('vercel api /v1/zebras');
    });

    it('prints the endpoints in a table of their own on a terminal', async () => {
      client.setArgv('help', 'search', 'groom', 'zebra', 'domains');
      expect(await help(client)).toBe(0);
      const stdout = stripAnsi(client.stdout.getFullOutput());
      const [commands, endpoints, ...rest] = stdout.trimEnd().split('\n\n');
      expect(rest).toEqual([]);
      // The long command of an endpoint does not change the columns of the
      // commands.
      expect(commands).toMatch(
        /^ {2}Command +Summary\n {2}vercel domains {2,}\S/
      );
      expect(commands).not.toContain('vercel api');
      // The command of an endpoint is too long for a column at 80 columns,
      // so its summary is below it. The command is never wrapped or cut.
      expect(endpoints.split('\n').slice(0, 2)).toEqual([
        '  API endpoint',
        '    Summary',
      ]);
      expect(endpoints).toContain(`\n  ${groom}\n    Groom a zebra`);

      client.reset();
      client.setArgv('help', 'search', 'groom a zebra');
      expect(await help(client)).toBe(0);
      expect(stripAnsi(client.stdout.getFullOutput())).toBe(
        `  API endpoint\n    Summary\n  ${groom}\n    Groom a zebra\n`
      );
    });

    it('never cuts or wraps the command of an endpoint on a narrow terminal', async () => {
      vi.spyOn(client.stdout, 'columns', 'get').mockReturnValue(40);
      client.setArgv('help', 'search', 'groom a zebra');
      expect(await help(client)).toBe(0);
      const lines = stripAnsi(client.stdout.getFullOutput()).split('\n');
      expect(groom.length).toBeGreaterThan(40);
      expect(lines).toContain(`  ${groom}`);
      expect(lines).toContain('    Groom a zebra');
    });

    it('gives the words of the command as the path with --json', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'groom a zebra', '--json');
      expect(await help(client)).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(helpSearchResultSchema.strict().parse(result)).toEqual(result);
      expect(result).toEqual({
        commands: [
          {
            path: [
              'api',
              '/v1/zebras/<ZEBRA_ID>/groom',
              '--method',
              'POST',
              '--raw-field',
              'brush=<BRUSH>',
            ],
            summary: 'Groom a zebra',
          },
        ],
      });

      // The words are as they are: quotes are for a shell, not for JSON.
      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'count zebras', '--json');
      expect(await help(client)).toBe(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).commands.map(
          (command: { path: string[] }) => command.path
        )
      ).toContainEqual(['api', '/v1/zebras?herd=<HERD>']);

      // The commands are before the endpoints in JSON too.
      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'groom', 'zebra', 'domains', '--json');
      expect(await help(client)).toBe(0);
      const paths: string[][] = JSON.parse(
        client.stdout.getFullOutput()
      ).commands.map((command: { path: string[] }) => command.path);
      expect(paths[0]).toEqual(['domains']);
      expect(paths.at(-1)?.[0]).toBe('api');
    });

    it('prints the help page of `vercel api` when an endpoint is the first result', async () => {
      client.reset();
      client.stdout.isTTY = false;
      expect(printCommandHelp(client, 'api', [])).toBe(0);
      const page = client.stdout.getFullOutput();

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'groom a zebra', '--with-help');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(
        `Command\tSummary\n${groom}\tGroom a zebra\n\n${page}`
      );

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv(
        'help',
        'search',
        'groom a zebra',
        '--with-help',
        '--json'
      );
      expect(await help(client)).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(helpSearchResultSchema.strict().parse(result)).toEqual(result);
      expect(result.commands[0].help).toBe(page);
      expect(result).not.toHaveProperty('next');
    });
  });

  describe('--json', () => {
    it('writes one result document that matches the declared schema', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain', '--json');
      expect(await help(client)).toBe(0);

      const stdout = client.stdout.getFullOutput();
      // One compact line when stdout is not a terminal.
      expect(stdout.endsWith('\n')).toBe(true);
      expect(stdout.trimEnd().split('\n')).toHaveLength(1);
      const result = JSON.parse(stdout);
      expect(helpSearchResultSchema.strict().parse(result)).toEqual(result);
      expect(Object.keys(result)).toEqual(['commands']);
      expect(result.commands[0]).toEqual({
        path: ['domains', 'add'],
        summary: expect.any(String),
      });
      for (const command of result.commands) {
        expect(Object.keys(command).sort()).toEqual(['path', 'summary']);
      }
      expect(result.commands.length).toBeLessThanOrEqual(10);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('indents the document on a terminal', async () => {
      client.setArgv('help', 'search', 'add a domain', '--json');
      expect(await help(client)).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout).toContain('\n  "commands": [');
      expect(helpSearchResultSchema.parse(JSON.parse(stdout))).toBeTruthy();
    });

    it('accepts --json before the query', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', '--json', 'add', 'a', 'domain');
      expect(await help(client)).toBe(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).commands[0].path
      ).toEqual(['domains', 'add']);
    });

    it('writes an empty list for no match', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'xyzzy', '--json');
      expect(await help(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        commands: [],
      });
      expect(client.stderr.getFullOutput()).toBe('');
    });
  });

  describe('--with-help', () => {
    /** What `vercel <path> --help` prints, from the entry point's own code. */
    function helpPage(root: string, tokens: string[], columns = 80): string {
      client.reset();
      client.stdout.isTTY = false;
      setColumns(columns);
      expect(printCommandHelp(client, root, tokens)).toBe(0);
      const page = client.stdout.getFullOutput();
      client.reset();
      return page;
    }

    /** The width of the terminal, until the next `client.reset()`. */
    function setColumns(columns: number) {
      Object.defineProperty(client.stdout, 'columns', { value: columns });
    }

    it('prints the list, an empty line, and the help page of the first result', async () => {
      const page = helpPage('domains', ['add']);
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain');
      await help(client);
      const list = client.stdout.getFullOutput();

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      expect(list.split('\n')[1]).toMatch(/^vercel domains add\t/);
      expect(client.stdout.getFullOutput()).toBe(`${list}\n${page}`);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('styles the page on a terminal, and not in a pipe', async () => {
      vi.stubEnv('TERM', 'xterm-256color');
      vi.stubEnv('NO_COLOR', '');
      vi.stubEnv('FORCE_COLOR', '1');
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      const styled = client.stdout.getFullOutput();
      // The page has the bold of help on a terminal.
      expect(styled.slice(styled.indexOf('\n\n'))).toContain('\u001b[1m');
      const stdout = stripAnsi(styled);
      expect(stdout).toMatch(/^ {2}Command +Summary\n {2}vercel domains add /);
      expect(stdout).toContain('\n\n▲ vercel domains add <domain>');
      expect(stdout).toContain('\nExamples:\n');
      expect(stdout.endsWith('\n')).toBe(true);
      expect(stdout.endsWith('\n\n')).toBe(false);

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toContain('\n\n▲ vercel domains');
      expect(client.stdout.getFullOutput()).not.toContain('\u001b');
    });

    it('wraps the page to the width of the terminal', async () => {
      const narrow = helpPage('domains', ['add'], 40);
      expect(narrow).not.toBe(helpPage('domains', ['add'], 200));

      client.stdout.isTTY = false;
      setColumns(40);
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout.slice(stdout.indexOf('\n\n') + 2)).toBe(narrow);
    });

    it('prints the page of a group when the group is the first result', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'telemetry', '--with-help');
      expect(await help(client)).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout.split('\n')[1]).toMatch(/^vercel telemetry\t/);
      expect(stdout).toContain('\n\n▲ vercel telemetry <command>');
      expect(stdout).toContain('\nCommands:\n');
    });

    it('prints root help when `vercel help` is the first result', async () => {
      // `vercel help --help` prints root help, not a page for `help`.
      const rootHelp = renderRootHelp(
        getRootHelpCommands(commandsStructs),
        80,
        createHelpTheme({ isTTY: false })
      );
      expect(getHelpPage(['help'], { stream: { isTTY: false } })).toBe(
        rootHelp
      );

      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'help', '--with-help');
      expect(await help(client)).toBe(0);
      const stdout = client.stdout.getFullOutput();
      expect(stdout.split('\n')[1]).toMatch(/^vercel help\t/);
      expect(stdout.slice(stdout.indexOf('\n\n') + 2)).toBe(rootHelp);
    });

    it('uses the width of stdout only for root help', async () => {
      // `vercel help --help` does not read the width of stderr, and
      // `vercel <command> --help` does.
      const widths = () => {
        Object.defineProperty(client.stdout, 'columns', { value: undefined });
        Object.defineProperty(client.stderr, 'columns', { value: 200 });
      };
      client.stdout.isTTY = false;
      widths();
      client.setArgv('help', 'search', 'help', '--with-help');
      expect(await help(client)).toBe(0);
      const rootPage = client.stdout.getFullOutput();
      expect(rootPage.slice(rootPage.indexOf('\n\n') + 2)).toBe(
        renderRootHelp(
          getRootHelpCommands(commandsStructs),
          80,
          createHelpTheme({ isTTY: false })
        )
      );

      const wide = helpPage('domains', ['add'], 200);
      expect(wide).not.toBe(helpPage('domains', ['add'], 80));
      client.stdout.isTTY = false;
      widths();
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      const commandPage = client.stdout.getFullOutput();
      expect(commandPage.slice(commandPage.indexOf('\n\n') + 2)).toBe(wide);
    });

    it('points to the help of a command that another program runs', async () => {
      // `vercel sandbox` hands its arguments to the sandbox CLI, which prints
      // its own help. The command metadata has no page for it.
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'sandbox');
      await help(client);
      const list = client.stdout.getFullOutput();
      expect(list.split('\n')[1]).toMatch(/^vercel sandbox\t/);

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'sandbox', '--with-help');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(list);
      expect(client.stderr.getFullOutput()).toBe(
        '\n  Read the help of the first command:\n    vercel sandbox --help\n'
      );

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'sandbox', '--with-help', '--json');
      expect(await help(client)).toBe(0);
      // The page is absent and known, so it is `null`, and `next` has the
      // command that prints the help.
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(helpSearchResultSchema.strict().parse(result)).toEqual(result);
      expect(result.commands[0]).toEqual({
        path: ['sandbox'],
        summary: expect.any(String),
        help: null,
      });
      expect(result.next).toEqual([
        {
          command: 'vercel sandbox --help',
          argv: ['vercel', 'sandbox', '--help'],
          when: 'Read the help of the first command',
        },
      ]);
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('keeps the global options of the run in the help command', async () => {
      client.stdout.isTTY = false;
      client.setArgv(
        'help',
        'search',
        'sandbox',
        '--with-help',
        '--cwd',
        '/tmp/project'
      );
      expect(await help(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toContain(
        '\n    vercel sandbox --help --cwd /tmp/project\n'
      );
    });

    it('prints no page when no command matches', async () => {
      client.setArgv('help', 'search', 'xyzzy', '--with-help');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        'No commands match "xyzzy".'
      );
    });

    it('puts the page as plain text in the first command with --json', async () => {
      const page = helpPage('domains', ['add']);
      // On a terminal with color too, the page in JSON has no styling.
      vi.stubEnv('TERM', 'xterm-256color');
      vi.stubEnv('NO_COLOR', '');
      vi.stubEnv('FORCE_COLOR', '1');
      client.setArgv('help', 'search', 'add a domain', '--with-help', '--json');
      expect(await help(client)).toBe(0);
      const result = JSON.parse(client.stdout.getFullOutput());
      expect(helpSearchResultSchema.strict().parse(result)).toEqual(result);
      expect(result.commands[0].path).toEqual(['domains', 'add']);
      expect(result.commands[0].help).toBe(page);
      expect(result.commands[0].help).not.toContain('\u001b');
      for (const command of result.commands.slice(1)) {
        expect(Object.keys(command).sort()).toEqual(['path', 'summary']);
      }
      expect(client.stderr.getFullOutput()).toBe('');
    });

    it('gives the page in JSON 80 columns on a terminal of any width', async () => {
      const page = helpPage('domains', ['add']);
      for (const columns of [40, 200]) {
        client.reset();
        setColumns(columns);
        client.setArgv(
          'help',
          'search',
          'add a domain',
          '--with-help',
          '--json'
        );
        expect(await help(client)).toBe(0);
        expect(
          JSON.parse(client.stdout.getFullOutput()).commands[0].help,
          `${columns} columns`
        ).toBe(page);
      }
    });

    it('adds no help field without --with-help', async () => {
      client.setArgv('help', 'search', 'add a domain', '--json');
      expect(await help(client)).toBe(0);
      for (const command of JSON.parse(client.stdout.getFullOutput())
        .commands) {
        expect(Object.keys(command).sort()).toEqual(['path', 'summary']);
      }
    });

    it('has the page of --help for every command that the search can return', () => {
      const noPage: string[] = [];
      const ownHelp: string[] = [];
      const different: string[] = [];
      for (const document of getCommandDocuments(commandsStructs)) {
        const path = document.path.join(' ');
        const page = getHelpPage(document.path, {
          columns: 80,
          stream: { isTTY: false },
        });
        if (page === undefined) {
          noPage.push(path);
          continue;
        }
        client.reset();
        client.stdout.isTTY = false;
        const [root, ...tokens] = document.path;
        const exitCode = printCommandHelp(client, root, tokens);
        if (exitCode === undefined) {
          ownHelp.push(path);
        } else if (exitCode !== 0 || client.stdout.getFullOutput() !== page) {
          different.push(path);
        }
      }
      client.reset();
      // Another program runs `vercel sandbox` and prints its help.
      expect(noPage).toEqual(['sandbox']);
      // These commands print their own help (`dynamicHelp`), which can show
      // more than their metadata has. The search prints the page from the
      // metadata.
      expect(ownHelp.sort()).toEqual([
        'connect create',
        'install',
        'integration add',
      ]);
      // The entry point answers `vercel help --help` with root help.
      expect(different).toEqual(['help']);
    });

    it('prints no page with --no-with-help', async () => {
      // Every on/off option has a `--no-` form, which is the same as no option.
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain');
      await help(client);
      const list = client.stdout.getFullOutput();

      client.reset();
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'add a domain', '--no-with-help');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe(list);
    });

    it('exits 2 without a query', async () => {
      client.setArgv('help', 'search', '--with-help');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        "Can't search commands without a query."
      );
    });

    it('records the option, alone and with --json', async () => {
      client.setArgv('help', 'search', 'add a domain', '--with-help');
      expect(await help(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:search', value: 'search' },
        { key: 'flag:with-help', value: 'TRUE' },
        { key: 'argument:query', value: '[REDACTED]' },
      ]);

      client.reset();
      client.setArgv('help', 'search', 'add a domain', '--with-help', '--json');
      expect(await help(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:search', value: 'search' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'flag:with-help', value: 'TRUE' },
        { key: 'argument:query', value: '[REDACTED]' },
      ]);
    });
  });

  describe('no match', () => {
    it('exits 0 and says so on stderr, with nothing on a terminal stdout', async () => {
      client.setArgv('help', 'search', 'xyzzy plugh');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        'No commands match "xyzzy plugh".'
      );
    });

    it('writes only the table header to a stdout that is not a terminal', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', 'xyzzy');
      expect(await help(client)).toBe(0);
      expect(client.stdout.getFullOutput()).toBe('Command\tSummary\n');
      expect(client.stderr.getFullOutput()).toContain(
        'No commands match "xyzzy".'
      );
    });

    it('removes control characters from the query that it prints', async () => {
      client.setArgv('help', 'search', 'xyzzy\u001b[31m\u0007\nplugh');
      expect(await help(client)).toBe(0);
      // The escape and the bell are gone, and the newline shows as `\n`.
      expect(client.stderr.getFullOutput()).toBe(
        '  No commands match "xyzzy\\nplugh".\n'
      );
    });
  });

  describe('usage errors', () => {
    it('exits 2 without a query', async () => {
      client.setArgv('help', 'search');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      const stderr = client.stderr.getFullOutput();
      expect(stderr).toContain("Can't search commands without a query.");
      expect(stderr).toContain('vercel help search <query>');
    });

    it('exits 2 for a query of spaces', async () => {
      client.setArgv('help', 'search', '   ', '');
      expect(await help(client)).toBe(2);
      expect(client.stderr.getFullOutput()).toContain(
        "Can't search commands without a query."
      );
    });

    it('writes one error document for a missing query with --json', async () => {
      client.setArgv('help', 'search', '--json');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(stderrJson()).toMatchObject({
        status: 'error',
        reason: 'missing_arguments',
        message: "Can't search commands without a query.",
        next: [
          {
            argv: ['vercel', 'help', 'search', '<query>'],
            when: expect.stringContaining('Replace <query>'),
          },
        ],
      });
    });

    it('searches with a long description of a task', async () => {
      // An agent can give its whole task. The search reads the first words.
      const task = `add a domain to my project ${'and then tell the team about it '.repeat(40)}`;
      expect(task.length).toBeGreaterThan(1_000);
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', task, '--json');
      expect(await help(client)).toBe(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).commands[0].path
      ).toEqual(['domains', 'add']);

      client.reset();
      client.setArgv('help', 'search', 'a'.repeat(1_000_000), '--json');
      expect(await help(client)).toBe(0);
      expect(JSON.parse(client.stdout.getFullOutput())).toEqual({
        commands: [],
      });
    });

    it('shows only the start of a long query that has no match', async () => {
      client.setArgv('help', 'search', `xyzzy ${'q'.repeat(500)}`);
      expect(await help(client)).toBe(0);
      expect(client.stderr.getFullOutput()).toBe(
        `  No commands match "xyzzy ${'q'.repeat(74)}…".\n`
      );
    });

    it('exits 2 for an unknown option', async () => {
      client.setArgv('help', 'search', 'domains', '--limit', '3');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain('--limit');
      expect(client.stderr.getFullOutput()).toContain(
        'vercel help search --help'
      );
    });

    it('writes one error document for an unknown option with --json', async () => {
      client.setArgv('help', 'search', 'domains', '--nope', '--json');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(stderrJson()).toMatchObject({
        status: 'error',
        reason: 'invalid_arguments',
      });
    });

    it('names an unknown option that comes before search', async () => {
      client.setArgv('help', '--nope', 'search', 'domain');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain('--nope');
      expect(client.stderr.getFullOutput()).not.toContain(
        'without the search command'
      );
    });

    it('exits 2 when it runs without the search command', async () => {
      // The entry point never does this: it answers `vercel help` itself.
      client.setArgv('help', 'deploy');
      expect(await help(client)).toBe(2);
      expect(client.stdout.getFullOutput()).toBe('');
      expect(client.stderr.getFullOutput()).toContain(
        "Can't find commands without the search command."
      );

      client.reset();
      client.setArgv('help', '--json');
      expect(await help(client)).toBe(2);
      expect(stderrJson()).toMatchObject({ reason: 'missing_command' });
    });

    it('reads words after -- as the query', async () => {
      client.stdout.isTTY = false;
      client.setArgv('help', 'search', '--json', '--', '--prod', 'deploy');
      expect(await help(client)).toBe(0);
      expect(
        JSON.parse(client.stdout.getFullOutput()).commands[0].path
      ).toEqual(['deploy']);
    });
  });

  describe('telemetry', () => {
    it('records the subcommand, the option, and only the presence of the query', async () => {
      client.setArgv('help', 'search', 'my-secret-project', 'domain', '--json');
      expect(await help(client)).toBe(0);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:search', value: 'search' },
        { key: 'flag:json', value: 'TRUE' },
        { key: 'argument:query', value: '[REDACTED]' },
      ]);
      expect(
        JSON.stringify(client.telemetryEventStore.readonlyEvents)
      ).not.toContain('my-secret-project');
    });

    it('records no query when there is none', async () => {
      client.setArgv('help', 'search');
      expect(await help(client)).toBe(2);
      expect(client.telemetryEventStore).toHaveTelemetryEvents([
        { key: 'subcommand:search', value: 'search' },
      ]);
    });
  });

  it('declares the options that the command reads', () => {
    expect(searchSubcommand.options.map(option => option.name)).toEqual([
      'json',
      'with-help',
    ]);
    expect(searchSubcommand.arguments).toMatchObject([
      { name: 'query', required: true, multiple: true },
    ]);
    // The search reads the words of examples. An example with `--with-help`
    // made `help search` the first result for other tasks.
    for (const example of searchSubcommand.examples) {
      expect(example.value).not.toContain('--with-help');
    }
  });
});
