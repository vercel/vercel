import type { Command } from '../help';
import { isListedRootCommand, summarize } from '../root-help';

/** A command that `vercel help search` found. */
export interface CommandMatch {
  /** The canonical path, without the CLI name: `['env', 'add']`. */
  path: string[];
  summary: string;
}

export const HELP_SEARCH_MAX_RESULTS = 10;
/** The most API endpoints that one search adds to the commands. */
export const HELP_SEARCH_MAX_ENDPOINTS = 5;

/**
 * The parts of command metadata that the search reads, and the weight of a
 * match in each part.
 */
const FIELD_WEIGHT = {
  /** The command's own name and its aliases. */
  name: 6,
  /** One word of a name made of several, as `deploy` in `deploy-hooks`. */
  namePart: 3,
  /**
   * The names and aliases of the groups above the command. They weigh as much
   * as the command's own name, so `telemetry disable` outranks `telemetry`
   * when the query has both words.
   */
  group: 6,
  /** One word of a group name made of several. */
  groupPart: 3,
  summary: 3,
  /** The command's description after its summary. */
  description: 1.5,
  /** The labels of the command's help examples. */
  example: 1.5,
  /** The option names in the command lines of the help examples. */
  usage: 0.5,
} as const;

type Field = keyof typeof FIELD_WEIGHT;
const FIELDS = Object.keys(FIELD_WEIGHT) as Field[];

/**
 * Words that say nothing about the task. `get` is not one of them: it is a
 * command name (`blob get`) and an alias of `inspect`.
 */
const STOPWORDS: ReadonlySet<string> = new Set(
  (
    'a an the to for of in on at by with from into onto as and or but if so ' +
    'my your our their his her this that these those is are am be been was ' +
    'were will it its i we you me us them they he she someone something ' +
    'how what which where when why who do does did can could should would ' +
    'want need have has had got please all some any each every just not no ' +
    'only also still now right there here up down out about using use via ' +
    'turn much many last hour hours minute minutes day days week month ' +
    'monthly today yesterday vercel cli command commands com www whats ' +
    'dont doesnt isnt cant wont im ive lets thats theres itself myself ' +
    'yourself themselves'
  ).split(' ')
);

/**
 * Prose forms that the CLI spells as one command or one registered word. The
 * words on the left are replaced by the words on the right before the stop
 * words are dropped.
 *
 * `log in` is also what `build log in production` says, so a phrase marked
 * `atStart` is replaced only at the start of the query or after a stop word
 * (`how do I log in`).
 */
const PHRASES: ReadonlyArray<{
  words: ReadonlyArray<string>;
  to: ReadonlyArray<string>;
  atStart?: true;
}> = [
  { words: ['log', 'in'], to: ['login'], atStart: true },
  { words: ['log', 'into'], to: ['login'], atStart: true },
  { words: ['sign', 'in'], to: ['login'] },
  { words: ['sign', 'into'], to: ['login'] },
  { words: ['log', 'out'], to: ['logout'], atStart: true },
  { words: ['sign', 'out'], to: ['logout'] },
  { words: ['sign', 'up'], to: ['signup'] },
  { words: ['roll', 'back'], to: ['rollback'] },
  { words: ['who', 'am', 'i'], to: ['whoami'] },
  { words: ['turn', 'on'], to: ['enable'] },
  { words: ['turn', 'off'], to: ['disable'] },
  { words: ['get', 'rid', 'of'], to: ['remove'] },
  { words: ['spin', 'up'], to: ['create'] },
  { words: ['hook', 'up'], to: ['connect'] },
  { words: ['env', 'var'], to: ['environment', 'variable'] },
  { words: ['env', 'vars'], to: ['environment', 'variable'] },
  { words: ['update', 'cli'], to: ['upgrade'] },
  { words: ['update', 'the', 'cli'], to: ['upgrade'] },
  { words: ['auto', 'update'], to: ['autoupdate'] },
  { words: ['auto', 'updates'], to: ['autoupdate'] },
  { words: ['auto', 'updating'], to: ['autoupdate'] },
];

/**
 * Words people use for a task, and the words of command metadata that stand
 * in for them. A synonym is a weaker match than the word itself.
 *
 * The first group is the registry's vocabulary: the "Use instead of" column
 * of its verb tables and the "Never say" column of its noun tables name the
 * words people use for a registered verb or noun. The second group is plain
 * English for a registered verb or noun. Add a word here when people use it
 * for a task and no command summary has it.
 */
const SYNONYMS: Readonly<Record<string, ReadonlyArray<string>>> = {
  // Registry verbs.
  show: ['list', 'inspect'],
  get: ['list', 'inspect'],
  describe: ['inspect'],
  info: ['inspect'],
  fetch: ['inspect'],
  view: ['inspect'],
  see: ['list', 'inspect'],
  new: ['create', 'add'],
  register: ['buy', 'create', 'add'],
  create: ['add'],
  add: ['create'],
  attach: ['add'],
  set: ['add', 'update'],
  edit: ['update'],
  patch: ['update'],
  modify: ['update'],
  change: ['update', 'set'],
  configure: ['update', 'set'],
  reorder: ['move'],
  find: ['search'],
  lookup: ['search'],
  delete: ['remove'],
  remove: ['delete'],
  off: ['disable'],
  // Registry nouns.
  org: ['team'],
  workspace: ['team'],
  app: ['project'],
  site: ['project'],
  repository: ['repo', 'git'],
  repo: ['repository', 'git'],
  release: ['deployment', 'deploy'],
  live: ['production', 'promote'],
  local: ['dev', 'development'],
  environment: ['env'],
  env: ['environment'],
  development: ['dev'],
  production: ['prod'],
  prod: ['production'],
  staging: ['preview'],
  secret: ['env', 'variable'],
  var: ['variable'],
  key: ['token'],
  connection: ['link'],
  hook: ['webhook'],
  canary: ['rolling', 'rollout'],
  gradual: ['rollout', 'rolling'],
  revert: ['rollback'],
  worker: ['daemon'],
  url: ['domain', 'alias'],
  entry: ['record'],
  record: ['entry'],
  certificate: ['cert'],
  cert: ['certificate'],
  ssl: ['cert', 'certificate'],
  tls: ['cert', 'certificate'],
  rewrite: ['route', 'routing'],
  ban: ['block'],
  blacklist: ['block'],
  blocklist: ['block'],
  allowlist: ['bypass'],
  bucket: ['blob', 'store'],
  database: ['storage', 'integration'],
  db: ['storage', 'integration'],
  postgres: ['storage', 'integration'],
  redis: ['storage', 'integration'],
  plugin: ['integration'],
  addon: ['integration'],
  toggle: ['flag'],
  feature: ['flag'],
  audience: ['segment'],
  cohort: ['segment'],
  container: ['sandbox'],
  vm: ['sandbox'],
  job: ['cron', 'schedule'],
  cron: ['schedule'],
  schedule: ['cron'],
  sink: ['drain'],
  span: ['trace'],
  stats: ['metrics', 'usage'],
  audit: ['activity'],
  outage: ['health'],
  incident: ['health'],
  vuln: ['vulnerability'],
  note: ['comment'],
  cap: ['budget'],
  quota: ['budget'],
  bill: ['invoice', 'usage', 'billing'],
  receipt: ['invoice'],
  statement: ['invoice'],
  article: ['kb', 'docs'],
  tutorial: ['kb'],
  configuration: ['config'],
  config: ['configuration'],
  // Plain English.
  ship: ['deploy'],
  launch: ['deploy'],
  undo: ['rollback', 'restore'],
  wipe: ['empty', 'delete'],
  erase: ['delete', 'remove'],
  clear: ['empty', 'purge'],
  destroy: ['delete', 'remove'],
  provision: ['create'],
  generate: ['create'],
  make: ['create'],
  purchase: ['buy'],
  cost: ['price', 'usage'],
  spend: ['usage', 'budget', 'billing'],
  spent: ['usage', 'billing'],
  stop: ['pause', 'disable'],
  offline: ['pause'],
  execute: ['run'],
  localhost: ['dev'],
  locally: ['dev'],
  tail: ['logs'],
  watch: ['logs'],
  error: ['logs'],
  crash: ['logs'],
  slow: ['metrics', 'traces'],
  latency: ['metrics', 'httpstat'],
  upload: ['put'],
  download: ['pull', 'export'],
  authenticate: ['login'],
  llm: ['models', 'gateway'],
  notify: ['notifications', 'monitors'],
  forward: ['drain'],
};

const MAX_QUERY_TERMS = 16;
const STEM_QUALITY = 0.9;
const SYNONYM_QUALITY = 0.8;
const MISSPELLING_QUALITY = 0.5;
const MISSPELLING_MIN_LENGTH = 5;
/** A word of this length or more can have two spelling mistakes. */
const MISSPELLING_LONG_LENGTH = 9;
/** A result must score at least this share of the best result's score. */
const RELATIVE_CUTOFF = 0.25;
/**
 * The lowest field score that says a command is about a word: a synonym in
 * a summary. It is a little under `3 * 0.8` so that rounding does not decide.
 */
const STRONG_MATCH = 2.39;
/**
 * A verb is generic when it, or a verb that stands in for it, names this
 * share of the commands: `list`, `inspect`, `add`, `create`, `remove`,
 * `delete`, `update`, `enable`, `disable`.
 */
const GENERIC_TERM_SHARE = 0.025;
/** The share of a match that the fields after the best field add. */
const OTHER_FIELDS_SHARE = 0.15;
/** A command whose path is the whole query scores this many times higher. */
const EXACT_PATH_BONUS = 1.5;
/** Each level below the first lowers a command's score by this share. */
const DEPTH_PENALTY = 0.08;

/**
 * Lowercase words of `text`, in order. An apostrophe joins its word
 * (`team's` is `teams`), so it does not leave a stray letter. Runs in linear
 * time.
 */
export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

/** `words` with each prose phrase replaced by the word the CLI uses. */
function replacePhrases(words: ReadonlyArray<string>): string[] {
  const result: string[] = [];
  let index = 0;
  while (index < words.length) {
    const phrase = PHRASES.find(
      candidate =>
        candidate.words.every(
          (word, offset) => words[index + offset] === word
        ) &&
        (!candidate.atStart || index === 0 || STOPWORDS.has(words[index - 1]))
    );
    if (phrase) {
      result.push(...phrase.to);
      index += phrase.words.length;
    } else {
      result.push(words[index]);
      index++;
    }
  }
  return result;
}

/**
 * The search terms of a query: its words without the stop words and without
 * single characters. A query has at most `MAX_QUERY_TERMS` terms, so a very
 * long query cannot make the search slow.
 */
export function queryTerms(query: string): string[] {
  const terms = new Set<string>();
  for (const word of replacePhrases(tokenize(query))) {
    if (word.length > 1 && !STOPWORDS.has(word)) {
      terms.add(word);
      if (terms.size === MAX_QUERY_TERMS) {
        break;
      }
    }
  }
  return [...terms];
}

/**
 * A word without its ending, so that `domains`, `deployment`, `removing`,
 * and `created` match `domain`, `deploy`, `remove`, and `create`. This is
 * not a dictionary form: two words match when their stems are the same or
 * differ only by a final `e`.
 */
function stem(word: string): string {
  const endings: ReadonlyArray<readonly [string, number]> = [
    ['ments', 10],
    ['ment', 9],
    ['ions', 7],
    ['ion', 6],
    ['ing', 6],
    ['ly', 6],
    ['ied', 6],
    ['ies', 5],
    ['es', 5],
    ['ed', 5],
    ['s', 4],
  ];
  for (const [ending, minLength] of endings) {
    if (word.length >= minLength && word.endsWith(ending)) {
      const base = word.slice(0, -ending.length);
      return ending === 'ies' || ending === 'ied' ? `${base}y` : base;
    }
  }
  return word;
}

/**
 * The key that two forms of one word share, or `undefined` for a word too
 * short to have forms.
 */
function stemKey(word: string): string | undefined {
  const key = stem(word).replace(/e$/, '');
  return key.length >= 3 ? key : undefined;
}

function sameStem(a: string, b: string): boolean {
  const key = stemKey(a);
  return key !== undefined && key === stemKey(b);
}

/**
 * Whether two long words differ by a small spelling mistake: one letter
 * added, dropped, changed, or swapped with the next one, or two such mistakes
 * in a very long word. The first letter must be the same.
 */
function isMisspelling(a: string, b: string): boolean {
  const shortest = Math.min(a.length, b.length);
  if (shortest < MISSPELLING_MIN_LENGTH || a[0] !== b[0]) {
    return false;
  }
  const allowed = shortest >= MISSPELLING_LONG_LENGTH ? 2 : 1;
  return (
    Math.abs(a.length - b.length) <= allowed && editDistance(a, b) <= allowed
  );
}

/**
 * The number of single-letter edits between two words, where swapping two
 * adjacent letters is one edit (optimal string alignment distance).
 */
function editDistance(a: string, b: string): number {
  let beforePrevious: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let best = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        best = Math.min(best, beforePrevious[j - 2] + 1);
      }
      current.push(best);
    }
    beforePrevious = previous;
    previous = current;
  }
  return previous[b.length];
}

/**
 * The words that stand in for `term`. A word that is not in any command's
 * metadata can be a misspelling: it gets the synonyms of the table word that
 * is nearest to it, so `delte` finds `remove` as `delete` does. A word that
 * the metadata has is never read as a misspelling of another word: `remote`
 * is not `remove`, and `attack` is not `attach`.
 */
function synonymsOf(term: string, isKnown: boolean): ReadonlyArray<string> {
  if (Object.hasOwn(SYNONYMS, term)) {
    return SYNONYMS[term];
  }
  const keys = Object.keys(SYNONYMS);
  const sameWord = keys.find(key => sameStem(term, key));
  if (sameWord) {
    return [sameWord, ...SYNONYMS[sameWord]];
  }
  if (isKnown) {
    return [];
  }
  let nearest: string | undefined;
  let nearestDistance = Number.POSITIVE_INFINITY;
  for (const key of keys) {
    if (isMisspelling(term, key)) {
      const distance = editDistance(term, key);
      if (distance < nearestDistance) {
        nearest = key;
        nearestDistance = distance;
      }
    }
  }
  return nearest ? [nearest, ...SYNONYMS[nearest]] : [];
}

/** The words of one part of a command's metadata, ready to match. */
interface FieldWords {
  words: ReadonlySet<string>;
  stems: ReadonlySet<string>;
  /** The words long enough to compare with a misspelled word. */
  long: ReadonlyArray<string>;
}

function fieldWords(words: Iterable<string>): FieldWords {
  const unique = new Set(words);
  const stems = new Set<string>();
  for (const word of unique) {
    const key = stemKey(word);
    if (key !== undefined) {
      stems.add(key);
    }
  }
  return {
    words: unique,
    stems,
    long: [...unique].filter(word => word.length >= MISSPELLING_MIN_LENGTH),
  };
}

/** One word of a query, ready to match. */
interface Term {
  word: string;
  stem: string | undefined;
  /** Some command's metadata has the word, so it is not a misspelling. */
  isKnown: boolean;
  synonyms: ReadonlyArray<string>;
  synonymStems: ReadonlyArray<string>;
}

function toTerm(word: string, vocabulary: FieldWords): Term {
  const stem = stemKey(word);
  const isKnown =
    vocabulary.words.has(word) ||
    (stem !== undefined && vocabulary.stems.has(stem));
  const synonyms = synonymsOf(word, isKnown);
  return {
    word,
    stem,
    isKnown,
    synonyms,
    synonymStems: synonyms.flatMap(synonym => stemKey(synonym) ?? []),
  };
}

/**
 * How well a word of a query matches one part of a command's metadata, from
 * 0 (no match) to 1 (the same word). Another form of the word is a weaker
 * match (`domain` and `domains`, `deploy` and `deployment`), a word that
 * stands in for it is weaker, and a spelling mistake in a long word that no
 * command has is weaker still.
 */
function termQuality(term: Term, field: FieldWords): number {
  if (field.words.has(term.word)) {
    return 1;
  }
  if (term.stem !== undefined && field.stems.has(term.stem)) {
    return STEM_QUALITY;
  }
  if (
    term.synonyms.some(synonym => field.words.has(synonym)) ||
    term.synonymStems.some(key => field.stems.has(key))
  ) {
    return SYNONYM_QUALITY;
  }
  if (
    !term.isKnown &&
    term.word.length >= MISSPELLING_MIN_LENGTH &&
    field.long.some(word => isMisspelling(term.word, word))
  ) {
    return MISSPELLING_QUALITY;
  }
  return 0;
}

/** Whether `word`, in any of its forms, is in `field`. */
function hasWord(field: FieldWords, word: string): boolean {
  const key = stemKey(word);
  return field.words.has(word) || (key !== undefined && field.stems.has(key));
}

export interface CommandDocument {
  /** The words to run after the CLI name. */
  path: string[];
  summary: string;
  /** The level of the command in the tree. A root command is at level 1. */
  depth: number;
  words: Record<Field, FieldWords>;
  /**
   * The command's path as one word, for each mix of names and aliases along
   * it: `envlist` and `envls` for `vercel env list`.
   */
  typedPaths: ReadonlySet<string>;
}

/** Help text that points at the help page, which a search result is not. */
const SEE_EXAMPLES = /\s*\(see examples below\)/gi;

/**
 * The names and aliases of `command` as search words. A name made of several
 * words (`deploy-hooks`) is one word in `whole`, so that `deploy` alone does
 * not match it as strongly as it matches `vercel deploy`, and its words are
 * in `parts`.
 */
function namesOf(command: Pick<Command, 'name' | 'aliases'>) {
  const whole: string[] = [];
  const parts: string[] = [];
  for (const name of [command.name, ...command.aliases]) {
    const words = tokenize(name);
    if (words.length === 1) {
      whole.push(words[0]);
    } else {
      whole.push(words.join(''));
      parts.push(...words);
    }
  }
  return { whole, parts };
}

/**
 * The words of the option names in an example command line, as `prod` for
 * `--prod`. The values in an example (`acme-web`, `example.com`) are made up,
 * so they are not search words.
 */
function optionWords(value: string | ReadonlyArray<string>): string[] {
  return [value]
    .flat()
    .flatMap(line => line.split(/\s+/))
    .filter(word => word.startsWith('--'))
    .flatMap(word => tokenize(word.split('=')[0]));
}

/**
 * Whether the help examples of `command` show `command` itself. The examples
 * of a group that does no work of its own show its subcommands.
 */
function hasOwnExamples(command: Command): boolean {
  return (
    !command.subcommands?.length ||
    command.arguments.length > 0 ||
    command.runsWithoutSubcommand === true
  );
}

/**
 * One document for each command that help lists, at every depth. A hidden
 * command and the commands below it are left out, as they are in help.
 */
export function getCommandDocuments(
  roots: ReadonlyArray<Pick<Command, 'name'> | Command>
): CommandDocument[] {
  const documents: CommandDocument[] = [];
  const visit = (command: Command, groups: ReadonlyArray<Command>) => {
    if (command.hidden) {
      return;
    }
    const names = namesOf(command);
    const groupNames = groups.map(namesOf);
    const examples = hasOwnExamples(command) ? command.examples : [];
    const description = command.description.replace(SEE_EXAMPLES, '');
    const summary = command.summary
      ? command.summary.replace(/\.$/, '')
      : summarize(description);
    let typedPaths = [''];
    for (const segment of [...groupNames, names]) {
      typedPaths = typedPaths.flatMap(prefix =>
        segment.whole.map(name => prefix + name)
      );
    }
    documents.push({
      path: [...groups.map(group => group.name), command.name],
      summary,
      depth: groups.length + 1,
      typedPaths: new Set(typedPaths),
      words: {
        name: fieldWords(names.whole),
        namePart: fieldWords(names.parts),
        group: fieldWords(groupNames.flatMap(group => group.whole)),
        groupPart: fieldWords(groupNames.flatMap(group => group.parts)),
        summary: fieldWords(tokenize(summary)),
        description: fieldWords(tokenize(description)),
        example: fieldWords(
          examples.flatMap(example => tokenize(example.name))
        ),
        usage: fieldWords(
          examples.flatMap(example => optionWords(example.value))
        ),
      },
    });
    for (const subcommand of command.subcommands ?? []) {
      visit(subcommand, [...groups, command]);
    }
  };
  for (const root of roots) {
    if (isListedRootCommand(root)) {
      visit(root, []);
    }
  }
  return documents;
}

/** One endpoint of the Vercel API, from the list that the CLI has in its build. */
export interface ApiEndpoint {
  method: string;
  /** The path of the endpoint, with its parameters in braces. */
  path: string;
  /** The operation ID, as `listAccessGroups`. */
  id: string;
  summary: string;
  tags: ReadonlyArray<string>;
  /** The query parameters that a call must have. */
  query?: ReadonlyArray<string>;
  /**
   * The fields of the JSON body that a call must have. A field with no type
   * is a string. `json` is an array or an object. A field has a `value` when
   * the API allows only one.
   */
  body?: ReadonlyArray<{ name: string; type?: string; value?: string }>;
}

/** `listAccessGroups` as `list Access Groups`. */
function splitCamelCase(text: string): string {
  return text.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
}

/**
 * The words of the `vercel api` command that calls `endpoint`, without the
 * CLI name. Each input that the call must have is a placeholder, and each
 * option has its long name.
 */
export function getEndpointCommand(endpoint: ApiEndpoint): string[] {
  // Two inputs with the same name get two placeholders.
  const used = new Map<string, number>();
  const placeholder = (name: string) => {
    const words = splitCamelCase(name)
      .replace(/[^A-Za-z0-9]+/g, '_')
      .replace(/^_|_$/g, '')
      .toUpperCase();
    const count = (used.get(words) ?? 0) + 1;
    used.set(words, count);
    return count === 1 ? `<${words}>` : `<${words}_${count}>`;
  };
  let path = endpoint.path.replace(/\{([^}]+)\}/g, (_, name: string) =>
    placeholder(name)
  );
  if (endpoint.query?.length) {
    path += `?${endpoint.query
      .map(name => `${name}=${placeholder(name)}`)
      .join('&')}`;
  }
  return [
    'api',
    path,
    // `vercel api` sends a GET request when it gets no method.
    ...(endpoint.method === 'GET' ? [] : ['--method', endpoint.method]),
    ...(endpoint.body ?? []).flatMap(({ name, type, value }) =>
      value !== undefined
        ? ['--raw-field', `${name}=${value}`]
        : type === 'json'
          ? // `--field` reads an array or an object from its JSON text.
            ['--field', `${name}=<JSON>`]
          : type === 'number' || type === 'boolean'
            ? ['--field', `${name}=${placeholder(name)}`]
            : // `--raw-field` sends a string as it is. `--field` reads `123`
              // as a number and `@name` as a file.
              ['--raw-field', `${name}=${placeholder(name)}`]
    ),
  ];
}

/**
 * One document for each API endpoint. The operation ID is its name, the
 * words of the ID are the parts of its name, and the words of its tags and
 * of its path are its groups.
 */
export function getEndpointDocuments(
  endpoints: ReadonlyArray<ApiEndpoint>
): CommandDocument[] {
  return endpoints.map(endpoint => {
    // The version and the parameters of a path are not words of a task.
    const segments = endpoint.path
      .split('/')
      .filter(
        segment =>
          segment && !/^v\d+$/.test(segment) && !segment.startsWith('{')
      );
    return {
      path: getEndpointCommand(endpoint),
      summary: endpoint.summary,
      // An endpoint below another one, as the projects of an access group
      // are below the access group, ranks lower for the same words.
      depth: Math.max(1, segments.length),
      typedPaths: new Set<string>(),
      words: {
        // The ID is one word, also when it has hyphens.
        name: fieldWords([tokenize(endpoint.id).join('')]),
        namePart: fieldWords(tokenize(splitCamelCase(endpoint.id))),
        group: fieldWords([]),
        groupPart: fieldWords([
          ...endpoint.tags.flatMap(tag => tokenize(splitCamelCase(tag))),
          ...segments.flatMap(segment => tokenize(segment)),
        ]),
        summary: fieldWords(tokenize(endpoint.summary)),
        description: fieldWords([]),
        example: fieldWords([]),
        usage: fieldWords([]),
      },
    };
  });
}

/**
 * Finds the commands that do the task `query` describes, best match first.
 *
 * The search reads only command metadata: names, summaries, descriptions,
 * and help examples. It makes no request and keeps nothing. Each word of the
 * query is scored against each command, a word that few commands match
 * counts for more, and a command that matches more of the words ranks higher.
 */
export function searchCommands(
  roots: ReadonlyArray<Pick<Command, 'name'> | Command>,
  query: string
): CommandMatch[] {
  return searchDocuments(getCommandDocuments(roots), query);
}

/**
 * Orders two paths by their text, the same way on every machine: the order
 * does not depend on the locale.
 */
function comparePaths(a: ReadonlyArray<string>, b: ReadonlyArray<string>) {
  const left = a.join(' ');
  const right = b.join(' ');
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * `searchCommands` for documents that are already made. To make the documents
 * of the command tree takes much longer than one search, and the tests run
 * about 2,000 searches on the same documents.
 */
export function searchDocuments(
  documents: ReadonlyArray<CommandDocument>,
  query: string
): CommandMatch[] {
  return rankDocuments(documents, query, HELP_SEARCH_MAX_RESULTS).map(toMatch);
}

/** The results of one search: commands, and API endpoints. */
export interface SearchResults {
  commands: CommandMatch[];
  /** Each endpoint as the `vercel api` command that calls it. */
  endpoints: CommandMatch[];
}

/**
 * The commands for `query`, and the API endpoints that `vercel api` calls for
 * it. The two are searched apart, so the endpoints do not change which
 * commands the search finds, or their order.
 *
 * A command does more for the caller than a request to the API: it checks
 * the input and prints a result that a person can read. So the commands are
 * the first results.
 *
 * An endpoint is a result only when it is about the task: it is about at
 * least as many words of the query as the best command is, about more than
 * half of the words that the endpoints know, and about two words or more
 * when the query has more than one. Words that no endpoint has, such as
 * `currently` in `cancel a deployment that is currently building`, do not
 * count against it.
 */
export function searchCommandsAndEndpoints(
  commandDocuments: ReadonlyArray<CommandDocument>,
  endpointDocuments: ReadonlyArray<CommandDocument>,
  query: string
): SearchResults {
  const commands = rankDocuments(
    commandDocuments,
    query,
    HELP_SEARCH_MAX_RESULTS
  );
  // The commands say which verbs are generic, because an endpoint has no
  // name that is a verb.
  const endpoints = rankDocuments(
    endpointDocuments,
    query,
    endpointDocuments.length,
    commandDocuments
  );
  const bestCommand = commands[0]?.strong ?? 0;
  return {
    commands: commands.map(toMatch),
    endpoints: endpoints
      .filter(
        endpoint =>
          endpoint.strong >= bestCommand &&
          endpoint.strong * 2 > endpoint.known &&
          (endpoint.strong >= 2 || endpoint.terms === 1)
      )
      .slice(0, HELP_SEARCH_MAX_ENDPOINTS)
      .map(toMatch),
  };
}

interface RankedDocument {
  document: CommandDocument;
  score: number;
  /** How many words of the query the document is about. */
  strong: number;
  /** How many words of the query some document is about. */
  known: number;
  /** How many words the query has. */
  terms: number;
}

function toMatch({ document }: RankedDocument): CommandMatch {
  return { path: document.path, summary: document.summary };
}

/**
 * The documents that match `query`, best match first, at most `limit`.
 * `verbDocuments` are the documents whose names say which verbs are generic.
 */
function rankDocuments(
  documents: ReadonlyArray<CommandDocument>,
  query: string,
  limit: number,
  verbDocuments: ReadonlyArray<CommandDocument> = documents
): RankedDocument[] {
  const words = queryTerms(query);
  if (words.length === 0) {
    return [];
  }
  // Every word of every document, to tell a known word from a misspelling.
  const vocabulary = fieldWords(
    documents.flatMap(document =>
      FIELDS.flatMap(field => [...document.words[field].words])
    )
  );
  const terms = words.map(word => toTerm(word, vocabulary));

  // For each term, the match of each document: the best field counts in
  // full and the other fields add a little, so that a command with long
  // help text does not outrank a command whose name is the match.
  const termMatches = terms.map(term =>
    documents.map(document => {
      let top = 0;
      let sum = 0;
      for (const field of FIELDS) {
        const fieldScore =
          FIELD_WEIGHT[field] * termQuality(term, document.words[field]);
        top = Math.max(top, fieldScore);
        sum += fieldScore;
      }
      return {
        score: top + OTHER_FIELDS_SHARE * (sum - top),
        // A match in a name or a summary says that the command is about the
        // word, and counts in full. A match only in an example or in the
        // long description counts in part.
        isStrong: top >= STRONG_MATCH,
        strength: Math.min(1, top / STRONG_MATCH),
      };
    })
  );

  // A term that matches few commands says more about the task.
  const termWeights = termMatches.map(matches => {
    const matched = matches.filter(match => match.score > 0).length;
    return Math.log(1 + (documents.length - matched + 0.5) / (matched + 0.5));
  });

  // A word that no command is about says nothing about the task, so it does
  // not count against the commands that match the other words.
  const knownTerms = termMatches.map(matches =>
    matches.some(match => match.isStrong)
  );
  const knownCount = knownTerms.filter(Boolean).length;
  if (knownCount === 0) {
    return [];
  }

  // `list` and `create` name many commands. When generic verbs are the only
  // words of the query that a command is about, and the query has other
  // words, the query is about something that the CLI does not do. A verb is
  // generic with the verbs that stand in for it, so `generate` and `make` are
  // as generic as `create`.
  const isGeneric = (term: Term) => {
    const family = new Set([term.word, ...term.synonyms]);
    for (const synonym of term.synonyms) {
      for (const next of SYNONYMS[synonym] ?? []) {
        family.add(next);
      }
    }
    const named = verbDocuments.filter(document =>
      [...family].some(word => hasWord(document.words.name, word))
    ).length;
    return named >= verbDocuments.length * GENERIC_TERM_SHARE;
  };
  if (
    knownCount < terms.length &&
    terms.every((term, index) => !knownTerms[index] || isGeneric(term))
  ) {
    return [];
  }

  // The query as one word, to find a command whose path is the whole query,
  // as `ai gateway` and `ai-gateway` are for `vercel ai-gateway`.
  const typedPath = tokenize(query).join('');

  const ranked = documents
    .map((document, index) => {
      let score = 0;
      let covered = 0;
      let strong = 0;
      for (let term = 0; term < terms.length; term++) {
        const match = termMatches[term][index];
        score += termWeights[term] * match.score;
        if (knownTerms[term]) {
          covered += match.strength;
        }
        if (match.isStrong) {
          strong++;
        }
      }
      const coverage = covered / knownCount;
      const depth = 1 - DEPTH_PENALTY * (document.depth - 1);
      const exactPath = document.typedPaths.has(typedPath)
        ? EXACT_PATH_BONUS
        : 1;
      return {
        document,
        score: score * coverage * depth * exactPath,
        strong,
        known: knownCount,
        terms: terms.length,
      };
    })
    .filter(entry => entry.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        a.document.depth - b.document.depth ||
        comparePaths(a.document.path, b.document.path)
    );

  const best = ranked[0]?.score ?? 0;
  return ranked
    .filter(entry => entry.score >= best * RELATIVE_CUTOFF)
    .slice(0, limit);
}
