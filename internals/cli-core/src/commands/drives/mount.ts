import { spawn } from 'node:child_process';
import { readdir, stat } from 'node:fs/promises';
import { posix, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import type Client from '../../util/client';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { isAPIError } from '../../util/errors-ts';
import type { DriveFsStat } from '../../util/drives/fs-stat';
import {
  getMountHelper,
  getMountHelperPackage,
} from '../../util/drives/mount-helper';
import output from '../../output-manager';
import { mountSubcommand } from './command';
import { driveFsPath, reportFsError, validateSnapshot } from './files-shared';
import {
  failure,
  isValidDriveName,
  parse,
  resolveProject,
  usageError,
  type DriveProject,
} from './shared';

interface HelperRequest {
  id: number;
  op: 'list' | 'read' | 'cancel';
  path: string;
  offset?: number;
  length?: number;
}

// At most this many API calls run at once. Programs like `rg` open many files
// together, and more calls only bring rate limits sooner.
const MAX_CONCURRENT_REQUESTS = 8;
// An API call that takes longer fails, and so does a request that waited
// longer for its turn, so a read fails before the mount helper stops waiting
// at 60 seconds.
const REQUEST_TIMEOUT_MS = 30_000;
const QUEUE_TIMEOUT_MS = 20_000;
// One listing of a folder fetches this many pages of everything below it, so
// browsing a tree takes a few API calls instead of one per folder.
const RECURSIVE_PAGES = 10;
const PAGE_SIZE = 1000;

type MountEntry = DriveFsStat & { name: string };

interface Target {
  client: Client;
  project: DriveProject;
  drive: string;
  snapshot: string;
  signal?: AbortSignal;
  listed?: Map<string, MountEntry[]>;
}

export default async function mount(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    mountSubcommand.options
  );
  const [drive, dir] = args;
  telemetry.trackCliArgumentDrive(drive);
  telemetry.trackCliArgumentDir(dir);
  if (!drive || !dir || args.length > 2) {
    return usageError(
      client,
      'Use drives mount <drive> <dir> --snapshot <id>.'
    );
  }
  if (!isValidDriveName(drive)) {
    return usageError(client, `${drive} is not a valid drive name.`);
  }
  const snapshot = validateSnapshot(client, '--snapshot', flags['--snapshot']);
  if (typeof snapshot === 'number') return snapshot;
  if (!snapshot) {
    return usageError(
      client,
      'Pass the drive snapshot to mount with --snapshot.'
    );
  }
  const mountpoint = resolve(client.cwd, dir);
  const isDir = await stat(mountpoint).then(
    s => s.isDirectory(),
    () => false
  );
  if (!isDir) {
    return usageError(client, `${dir} is not a folder. Create it first.`);
  }
  if ((await readdir(mountpoint)).length > 0) {
    return usageError(client, `${dir} isn't empty. Mount on an empty folder.`);
  }
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;
  const target: Target = { client, project, drive, snapshot };

  output.spinner('Checking the snapshot');
  try {
    await listPage(target, '/', undefined, 1);
  } catch (error) {
    return reportFsError(client, error, {
      action: 'mount',
      drive,
      project,
      snapshot,
    });
  }
  output.stopSpinner();

  const helper = await findHelper(client);
  if (typeof helper === 'number') return helper;
  return runHelper(target, helper, mountpoint);
}

function runHelper(base: Target, helper: string, mountpoint: string) {
  const { client, drive, snapshot } = base;
  const listed = new Map<string, MountEntry[]>();
  const inFlight = new Map<number, AbortController>();
  const queue = limit(MAX_CONCURRENT_REQUESTS);
  return new Promise<number>(done => {
    let ready = false;
    let exited = false;
    const child = spawn(helper, [mountpoint], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const stop = () => child.kill('SIGTERM');
    const finish = (code: number) => {
      if (exited) return;
      exited = true;
      for (const request of inFlight.values()) request.abort();
      process.off('SIGINT', stop);
      process.off('SIGTERM', stop);
      done(code);
    };
    process.on('SIGINT', stop);
    process.on('SIGTERM', stop);

    child.on('error', error =>
      finish(
        failure(
          client,
          AGENT_REASON.MISSING_REQUIREMENTS,
          `Couldn't start the mount helper: ${error.message}`,
          1
        )
      )
    );
    child.stdin.on('error', error =>
      output.debug(`Writing to the mount helper failed: ${error}`)
    );
    child.on('exit', code => {
      if (!ready && code !== 0) {
        return finish(
          failure(
            client,
            AGENT_REASON.MISSING_REQUIREMENTS,
            `Couldn't mount ${mountpoint}. Check that FUSE is installed: fuse3 on Linux, macFUSE on macOS.`,
            1
          )
        );
      }
      finish(code ?? 1);
    });

    const reply = (message: object) => {
      if (!exited && child.stdin.writable) {
        child.stdin.write(`${JSON.stringify(message)}\n`);
      }
    };
    createInterface({ input: child.stdout }).on('line', line => {
      const message = parseHelperLine(line);
      if (message === 'ready') {
        ready = true;
        output.log(
          `Mounted snapshot ${snapshot} of drive ${drive} at ${mountpoint}. Press Ctrl-C to unmount.`
        );
      } else if (message?.op === 'cancel') {
        inFlight.get(message.id)?.abort();
      } else if (message && !exited) {
        const request = new AbortController();
        inFlight.set(message.id, request);
        const target = { ...base, signal: request.signal, listed };
        handle(target, message, queue)
          .then(reply)
          .finally(() => inFlight.delete(message.id));
      } else if (!message) {
        output.debug(`Ignored a line from the mount helper: ${line}`);
      }
    });
  });
}

function parseHelperLine(line: string): HelperRequest | 'ready' | undefined {
  let message: unknown;
  try {
    message = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null) return undefined;
  const fields = message as Record<string, unknown>;
  if (fields.event === 'ready') return 'ready';
  if (
    typeof fields.id !== 'number' ||
    (fields.op !== 'list' && fields.op !== 'read' && fields.op !== 'cancel') ||
    typeof fields.path !== 'string'
  ) {
    return undefined;
  }
  return message as HelperRequest;
}

async function findHelper(client: Client): Promise<string | number> {
  const fromEnv = process.env.VERCEL_DRIVES_MOUNT_HELPER;
  if (fromEnv) return fromEnv;
  const packageName = getMountHelperPackage();
  if (!packageName) {
    return failure(
      client,
      AGENT_REASON.MISSING_REQUIREMENTS,
      'drives mount works on macOS and Linux only.',
      1
    );
  }
  try {
    return await getMountHelper(packageName, {
      onInstall: () => output.log(`Installing ${packageName}…`),
    });
  } catch (error) {
    return failure(
      client,
      AGENT_REASON.MISSING_REQUIREMENTS,
      `Couldn't install ${packageName}: ${error instanceof Error ? error.message : String(error)}`,
      1
    );
  }
}

function limit(max: number) {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (running >= max) await new Promise<void>(go => waiting.push(go));
    running++;
    try {
      return await task();
    } finally {
      running--;
      waiting.shift()?.();
    }
  };
}

async function handle(
  target: Target,
  request: HelperRequest,
  queue: ReturnType<typeof limit>
): Promise<object> {
  if (request.op === 'list' && target.listed?.has(request.path)) {
    return answer(target, request);
  }
  const arrived = Date.now();
  return queue(() =>
    target.signal?.aborted || Date.now() - arrived > QUEUE_TIMEOUT_MS
      ? Promise.resolve({ id: request.id, errno: 'EAGAIN' })
      : answer(target, request)
  );
}

class RequestTimeout extends Error {}

/** Runs one API call, aborting it after REQUEST_TIMEOUT_MS. */
async function inTime<T>(
  signal: AbortSignal | undefined,
  call: (signal: AbortSignal) => Promise<T>
): Promise<T> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, REQUEST_TIMEOUT_MS);
  try {
    return await call(controller.signal);
  } catch (error) {
    throw timedOut ? new RequestTimeout(`${error}`) : error;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

async function answer(target: Target, request: HelperRequest): Promise<object> {
  try {
    if (request.op === 'list') {
      return { id: request.id, entries: await list(target, request.path) };
    }
    return { id: request.id, data: await read(target, request) };
  } catch (error) {
    if (request.op === 'read' && isAPIError(error) && error.status === 416) {
      return { id: request.id, data: '' };
    }
    output.debug(`Mount ${request.op} failed: ${error}`);
    return { id: request.id, errno: toErrno(error, target.signal) };
  }
}

function toErrno(error: unknown, signal: AbortSignal | undefined) {
  if (
    signal?.aborted ||
    error instanceof RequestTimeout ||
    (isAPIError(error) && error.status === 429)
  ) {
    return 'EAGAIN';
  }
  const code = isAPIError(error) ? error.code : undefined;
  return typeof code === 'string' && code.startsWith('E') ? code : 'EIO';
}

async function read(
  { client, project, drive, snapshot, signal }: Target,
  request: HelperRequest
): Promise<string> {
  const offset = request.offset ?? 0;
  const length = request.length ?? 0;
  if (length <= 0) return '';
  return inTime(signal, async signal => {
    const response: Response = await client.fetch(
      driveFsPath(project, drive, 'read', {
        path: request.path,
        ref: snapshot,
      }),
      {
        accountId: project.org.id,
        redactUrl: true,
        json: false,
        signal,
        headers: { Range: `bytes=${offset}-${offset + length - 1}` },
      }
    );
    if (response.status !== 206) {
      void response.body?.cancel().catch(() => undefined);
      throw new Error(`Expected a partial read, got HTTP ${response.status}`);
    }
    return Buffer.from(await response.arrayBuffer()).toString('base64');
  });
}

function listPage(
  { client, project, drive, snapshot, signal }: Target,
  path: string,
  cursor: string | undefined,
  limit: number,
  recursive = false
) {
  return inTime(signal, signal =>
    client.fetch<{
      entries: DriveFsStat[];
      pagination: { next: string | null };
    }>(
      driveFsPath(project, drive, 'list', {
        path,
        ref: snapshot,
        limit: String(limit),
        cursor,
        recursive: recursive ? 'true' : undefined,
      }),
      { accountId: project.org.id, redactUrl: true, signal }
    )
  );
}

/**
 * Lists a folder from the folders an earlier listing fetched, or lists it and
 * everything below it, keeping the other folders for the helper to ask for.
 */
async function list(target: Target, path: string): Promise<MountEntry[]> {
  const listed = target.listed ?? new Map<string, MountEntry[]>();
  const known = listed.get(path);
  if (known) {
    listed.delete(path);
    return known;
  }
  const folders = new Map<string, MountEntry[]>([[path, []]]);
  let cursor: string | undefined;
  let last: string | undefined;
  for (let pages = 0; pages < RECURSIVE_PAGES; pages++) {
    const page = await listPage(target, path, cursor, PAGE_SIZE, true);
    for (const entry of page.entries) {
      const parent = posix.dirname(entry.path);
      const siblings = folders.get(parent) ?? [];
      folders.set(parent, siblings);
      siblings.push({ ...entry, name: posix.basename(entry.path) });
      if (entry.type === 'dir' && !folders.has(entry.path)) {
        folders.set(entry.path, []);
      }
      last = entry.path;
    }
    const previous = cursor;
    cursor = page.pagination.next ?? undefined;
    if (!cursor) break;
    if (cursor === previous) {
      folders.clear();
      break;
    }
  }
  if (cursor && last) {
    // A folder comes right before its contents, so only the folders on the
    // way to the last entry may have more entries in the pages not fetched.
    for (let p = last; p !== path && p !== '/'; p = posix.dirname(p)) {
      folders.delete(p);
    }
  }
  const entries = cursor
    ? await listAll(target, path)
    : (folders.get(path) ?? []);
  folders.delete(path);
  for (const [folder, children] of folders) listed.set(folder, children);
  return entries;
}

async function listAll(target: Target, path: string) {
  const entries: MountEntry[] = [];
  let cursor: string | undefined;
  do {
    const page = await listPage(target, path, cursor, PAGE_SIZE);
    for (const entry of page.entries) {
      entries.push({ ...entry, name: posix.basename(entry.path) });
    }
    const previous = cursor;
    cursor = page.pagination.next ?? undefined;
    if (cursor === previous) cursor = undefined;
  } while (cursor);
  return entries;
}
