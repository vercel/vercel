const originalCwd = process.cwd();
import { afterAll, beforeAll, afterEach } from 'vitest';

// Register Jest matcher extensions for CLI unit tests
import './matchers';

import chalk from 'chalk';
import { PassThrough } from 'stream';
import type { Server } from 'http';
import { createServer } from 'http';
import type { Express, ExpressRouter } from 'express';
import express, { Router } from 'express';
import { listen } from 'async-listen';
import type { FetchOptions } from '../../src/util/client';
import Client from '../../src/util/client';
import stripAnsi from 'strip-ansi';
import ansiEscapes from 'ansi-escapes';
import { TelemetryEventStore } from '../../src/util/telemetry';
import output from '../../src/output-manager';
import { resetDeprecatedShorthands } from '../../src/util/get-args';
import { resetProtectedArgValues } from '../../src/util/redact-args';
import { setCommandFlagsSpecification } from '../../src/util/get-flags-specification';

const ignoredAnsi = new Set([ansiEscapes.cursorHide, ansiEscapes.cursorShow]);

// Disable colors in `chalk` so that tests don't need
// to worry about ANSI codes
chalk.level = 0;

export type Scenario = ExpressRouter;

type WriteCallback = (error?: Error | null) => void;

class MockStream extends PassThrough implements NodeJS.WriteStream {
  isTTY: boolean;
  #_fullOutput: string = '';
  #_chunks: Array<string> = [];
  #_rawChunks: Array<string> = [];

  constructor() {
    super();
    this.isTTY = true;
  }

  override _write(
    chunk: any,
    encoding: BufferEncoding,
    callback: (error?: Error | null | undefined) => void
  ): void {
    const str = chunk.toString();

    this.#_fullOutput += str;

    // There's some ANSI Inquirer just send to keep state of the terminal clear; we'll ignore those since they're
    // unlikely to be used by end users or part of prompt code.
    if (!ignoredAnsi.has(str)) {
      this.#_rawChunks.push(str);
    }

    // Stripping the ANSI codes here because Inquirer will push commands ANSI (like cursor move.)
    // This is probably fine since we don't care about those for testing; but this could become
    // an issue if we ever want to test for those.
    if (stripAnsi(str).trim().length > 0) {
      this.#_chunks.push(str);
    }
    super._write(chunk, encoding, callback);
  }

  getLastChunk({ raw }: { raw?: boolean }): string {
    const chunks = raw ? this.#_rawChunks : this.#_chunks;
    const lastChunk = chunks[chunks.length - 1];
    return lastChunk ?? '';
  }

  getFullOutput(): string {
    return this.#_fullOutput;
  }

  // BEGIN: Stub the `WriteStream` interface to avoid TypeScript errors
  bufferSize = 0;
  bytesRead = 0;
  bytesWritten = 0;
  connecting = false;
  localAddress = '';
  localPort = 0;
  readonly remoteAddress = undefined;
  readonly remoteFamily = undefined;
  readonly remotePort = undefined;
  allowHalfOpen = false;
  readyState = 'readOnly' as const;
  // These are for the `ora` module
  clearLine() {
    return true;
  }
  cursorTo() {
    return true;
  }
  getColorDepth() {
    return 1;
  }
  hasColors() {
    return false;
  }
  getWindowSize(): [number, number] {
    return [80, 24];
  }
  moveCursor() {
    return false;
  }
  get columns() {
    return 80;
  }
  get rows() {
    return 24;
  }
  clearScreenDown() {
    return true;
  }
  connect() {
    return this;
  }
  setTimeout() {
    return this;
  }
  setNoDelay() {
    return this;
  }
  setKeepAlive() {
    return this;
  }
  address() {
    return {};
  }
  unref() {
    return this;
  }
  ref() {
    return this;
  }
  destroySoon() {
    return;
  }
  resetAndDestroy() {
    return this;
  }
  autoSelectFamilyAttemptedAddresses: string[] = [];
  pending = false;
  // END: Stub `WriteStream` interface to avoid TypeScript errors
}

class MockTelemetryEventStore extends TelemetryEventStore {
  async save(): Promise<void> {
    return;
  }
}

function setupMockServer(mockClient: MockClient): Express {
  const app = express();
  app.use(express.json());

  // play scenario
  app.use((req, res, next) => {
    mockClient.scenario(req, res, next);
  });

  // Deploy follows `/events` even without `--logs`. Tests that don't stub it
  // used to 500 here, and printEvents retried after the command returned,
  // leaking sockets until the chunk watchdog killed the vitest worker.
  app.use((req, res, next) => {
    if (
      req.method === 'GET' &&
      /^\/v\d+\/now\/deployments\/[^/]+\/events$/.test(req.path)
    ) {
      res.end();
      return;
    }
    next?.();
  });

  // catch requests that were not intercepted
  app.use((req, res) => {
    const message = `[Vercel API Mock] \`${req.method} ${req.path}\` was not handled.`;
    console.warn(message);
    res.status(500).json({
      error: {
        code: 'mock_unimplemented',
        message,
      },
    });
  });

  // global error handling must be last
  // @ts-ignore - this signature is actually valid
  app.use((error, _req, res, _next) => {
    res.status(500).json({
      error: {
        message: error.message,
      },
    });
  });

  return app;
}

export class MockClient extends Client {
  stdin!: MockStream;
  stdout!: MockStream;
  stderr!: MockStream;
  scenario: Scenario;
  mockServer?: Server;
  private app: Express;

  constructor() {
    super({
      // Gets populated in `startMockServer()`
      apiUrl: '',
      // Gets re-initialized for every test in `reset()`
      argv: [],
      authConfig: {},
      config: {},
      localConfig: {},
      stdin: new MockStream(),
      stdout: new MockStream(),
      stderr: new MockStream(),
      telemetryEventStore: new MockTelemetryEventStore({
        config: undefined,
      }),
    });

    this.scenario = Router();
    this.app = setupMockServer(this);

    this.reset();
  }

  reset() {
    this.stdin = new MockStream();

    this.stdout = new MockStream();
    this.stdout.setEncoding('utf8');
    this.stdout.end = () => this.stdout;
    // Mirror JSON written to stdout into console.log so existing
    // tests that spy on console.log still see the structured payload,
    // while the real CLI only writes once to stdout.
    const originalStdoutWrite = this.stdout.write.bind(this.stdout);
    this.stdout.write = (
      chunk: unknown,
      encoding?: BufferEncoding | WriteCallback,
      callback?: WriteCallback
    ) => {
      const str =
        typeof chunk === 'string'
          ? chunk
          : Buffer.isBuffer(chunk)
            ? chunk.toString('utf8')
            : String(chunk);
      const trimmed = str.trim();
      if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
        console.log(trimmed);
      }
      return typeof encoding === 'string'
        ? originalStdoutWrite(chunk, encoding, callback)
        : originalStdoutWrite(chunk, encoding ?? callback);
    };
    this.stdout.pause();

    this.stderr = new MockStream();
    this.stderr.setEncoding('utf8');
    this.stderr.end = () => this.stderr;
    this.stderr.pause();
    this.stderr.isTTY = true;

    output.initialize({
      stream: this.stderr,
      supportsHyperlink: false,
      quiet: false,
    });

    super.setArgv([]);
    this.authConfig = {
      token: 'token_dummy',
      skipWrite: true,
    };
    this.config = {};
    this.savedTeam = undefined;
    this.localConfig = {};
    this.localConfigPath = undefined;
    this.user = undefined;
    this.userPromise = undefined;
    this.teams = undefined;
    this.teamsPromise = undefined;
    this.tokenIntrospection = undefined;

    this.scenario = Router();

    this.cwd = originalCwd;
    this.telemetryEventStore.reset();
    resetDeprecatedShorthands();
    resetProtectedArgValues();
    setCommandFlagsSpecification(undefined);

    // Reset agent and confirmation flags
    this.isAgent = false;
    this.agentName = undefined;
    this.shownDirectory = undefined;
    this.dangerouslySkipPermissions = false;
    this.nonInteractive = false;
    this.noRetry = false;
    this.ignoresSavedTeam = false;
    this.filesystemOnlyRepoDiscovery = undefined;
    this.jsonMode = undefined;
  }

  events = {
    keypress(
      key:
        | string
        | {
            name?: string | undefined;
            ctrl?: boolean | undefined;
            meta?: boolean | undefined;
            shift?: boolean | undefined;
          }
    ) {
      if (typeof key === 'string') {
        client.stdin.emit('keypress', null, { name: key });
      } else {
        client.stdin.emit('keypress', null, key);
      }
    },
    type(text: string) {
      client.stdin.write(text);
      for (const char of text) {
        client.stdin.emit('keypress', null, { name: char });
      }
    },
  };

  getScreen({ raw }: { raw?: boolean } = {}): string {
    const stderr = client.stderr;
    const lastScreen = stderr.getLastChunk({ raw });
    return raw ? lastScreen : stripAnsi(lastScreen).trim();
  }

  getFullOutput(): string {
    const stderr = client.stderr;
    return stderr.getFullOutput();
  }

  async startMockServer() {
    this.mockServer = createServer(this.app);
    await listen(this.mockServer, 0);
    const address = this.mockServer.address();
    if (!address || typeof address === 'string') {
      throw new Error('Unexpected http server address');
    }
    this.apiUrl = `http://127.0.0.1:${address.port}`;
  }

  stopMockServer() {
    return new Promise<void>((resolve, reject) => {
      if (!this.mockServer?.close) {
        reject(new Error(`mockServer did not exist when closing`));
        return;
      }

      this.mockServer.closeAllConnections?.();
      this.mockServer.close(error => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
  }

  setArgv(argv: string[]): void;
  setArgv(...argv: string[]): void;
  setArgv(argvOrFirst?: string[] | string, ...rest: string[]) {
    if (Array.isArray(argvOrFirst) && argvOrFirst[0] === process.execPath) {
      super.setArgv(argvOrFirst);
      const end = argvOrFirst.indexOf('--');
      this.noRetry = (
        end === -1 ? argvOrFirst : argvOrFirst.slice(0, end)
      ).includes('--no-retry');
      return;
    }
    const argv = Array.isArray(argvOrFirst)
      ? argvOrFirst
      : typeof argvOrFirst === 'string'
        ? [argvOrFirst, ...rest]
        : [];

    super.setArgv([process.execPath, 'cli.js', ...argv]);
    const end = argv.indexOf('--');
    this.noRetry = (end === -1 ? argv : argv.slice(0, end)).includes(
      '--no-retry'
    );

    output.initialize({
      debug: argv.includes('--debug') || argv.includes('-d'),
      noColor: argv.includes('--no-color'),
      supportsHyperlink: false,
    });
  }

  resetOutput() {
    output.initialize({
      debug: false,
      noColor: false,
      supportsHyperlink: true,
    });
  }

  useScenario(scenario: Scenario) {
    this.scenario = scenario;
  }

  /**
   * Client's fetch automatically retries, but for mocked
   * requests we don't want to retry by default.
   */
  fetch(url: string, opts: FetchOptions = {}): Promise<any> {
    if (!opts.retry) {
      opts.retry = {
        retries: 0,
      };
    }
    return super.fetch(url, opts);
  }
}

export const client = new MockClient();

beforeAll(async () => {
  await client.startMockServer();
});

afterEach(async context => {
  let extraError;

  if (context.task.result?.state === 'fail') {
    const stderr = client.stderr.getFullOutput() || '(none)';
    const stdout = client.stdout.getFullOutput() || '(none)';

    // we have to capture this data before calling `client.reset()`
    extraError = `(retrieving command output because of test failure)\n\n[STDERR]\n${stderr}\n\n[STDOUT]\n${stdout}`;
  }

  client.reset();

  if (extraError) {
    // we want to throw this after calling `client.reset()`
    // so the next test has a clear state
    throw new Error(extraError);
  }
});

afterAll(async () => {
  await client.stopMockServer();
});
