import { open, stat, type FileHandle } from 'node:fs/promises';
import { relative, resolve } from 'node:path';
import { PassThrough, pipeline, type Readable } from 'node:stream';
import bytes from 'bytes';
import { getPlatformEnv } from '@vercel/build-utils';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import { effectsDigest, requireApproval } from '../../util/approval';
import { isAPIError } from '../../util/errors-ts';
import { remoteText } from '../../util/output/remote-text';
import type { DrivesFlags } from '../../util/telemetry/commands/drives';
import { isTeamExplicit } from '../../util/teams/is-team-explicit';
import { importSubcommand } from './command';
import {
  ArchiveChangedError,
  ArchiveError,
  DEFAULT_PIECE_SIZE,
  MAX_PIECE_SIZE,
  MIN_PIECE_SIZE,
  ShortReadError,
  StreamPieces,
  filePieceBody,
  hashFilePieces,
  planFilePieces,
  type FilePiece,
} from './import-pieces';
import {
  reportChangeError,
  sendChange,
  type ChangeOptions,
  validateChangeOptions,
  writeChangeReceipt,
} from './files-changes';
import {
  driveFsPath,
  fileStep,
  reportFsError,
  validateDriveArguments,
} from './files-shared';
import {
  failure,
  getDrive,
  parse,
  parseDriveSize,
  pinnedArgv,
  reportError,
  resolveProject,
  teamSlug,
  usageError,
  type DriveProject,
} from './shared';

type Source =
  | { type: 'stdin' }
  | {
      type: 'file';
      path: string;
      display: string;
      size: number;
      pieces: FilePiece[];
      /** Every read of the archive goes through this one handle. */
      handle: FileHandle;
    };

interface Landed {
  number: number;
  size: number;
  revision: string | null;
}

/** What's in the directory the archive unpacks into. */
type Contents = 'empty' | 'occupied' | 'unchecked';

export default async function importDrive(client: Client, argv: string[]) {
  const { args, flags, telemetry } = parse(
    client,
    argv,
    importSubcommand.options
  );
  telemetry.trackCliArgumentDrive(args[0]);
  telemetry.trackCliArgumentPath(args[1]);
  const target = validateDriveArguments(client, args, { pathRequired: false });
  if (typeof target === 'number') return target;
  const options = validateChangeOptions(client, flags);
  if (typeof options === 'number') return options;
  const file = flags['--file'];
  if (!file) {
    return usageError(
      client,
      'Pass the tar archive to import with --file <PATH>, or --file - for stdin.'
    );
  }
  if (file === '-' && client.stdin.isTTY) {
    return usageError(
      client,
      "Can't read the archive from a terminal. Pipe it into stdin, or pass --file <PATH>."
    );
  }
  const pieceSize =
    flags['--piece-size'] === undefined
      ? DEFAULT_PIECE_SIZE
      : parseDriveSize(flags['--piece-size']);
  if (
    pieceSize === undefined ||
    pieceSize < MIN_PIECE_SIZE ||
    pieceSize > MAX_PIECE_SIZE
  ) {
    return usageError(
      client,
      `--piece-size must be a size from ${bytes(MIN_PIECE_SIZE)} to ${bytes(MAX_PIECE_SIZE)}, such as 512MB.`
    );
  }
  const fromPiece = flags['--from-piece'] ?? 1;
  if (!Number.isSafeInteger(fromPiece) || fromPiece < 1) {
    return usageError(client, '--from-piece must be a whole number from 1.');
  }
  if (fromPiece > 1 && file === '-') {
    return usageError(
      client,
      "--from-piece needs an archive file, since stdin can't be read again. Pass it with --file <PATH>."
    );
  }
  const source = await checkSource(client, file, pieceSize);
  if (typeof source === 'number') return source;
  try {
    return await importSource(client, {
      flags,
      target,
      options,
      file,
      pieceSize,
      fromPiece,
      source,
    });
  } finally {
    if (source.type === 'file') await source.handle.close();
  }
}

async function importSource(
  client: Client,
  {
    flags,
    target,
    options,
    file,
    pieceSize,
    fromPiece,
    source,
  }: {
    flags: DrivesFlags;
    target: { drive: string; path: string };
    options: ChangeOptions;
    file: string;
    pieceSize: number;
    fromPiece: number;
    source: Source;
  }
): Promise<number> {
  const totalPieces = source.type === 'file' ? source.pieces.length : undefined;
  if (totalPieces !== undefined && fromPiece > totalPieces) {
    return usageError(
      client,
      `--from-piece is past the end of ${file}, which is ${totalPieces} piece${totalPieces === 1 ? '' : 's'} of up to ${bytes(pieceSize)}.`
    );
  }
  const project = await resolveProject(client, flags['--project']);
  if (typeof project === 'number') return project;

  output.spinner('Fetching drive');
  let driveId: string;
  try {
    driveId = (await getDrive(client, project, target.drive)).id;
  } catch (error) {
    return reportError(client, error, {
      action: 'import into',
      name: target.drive,
      projectTarget: project.target,
    });
  }
  const contents = await checkContents(client, project, target);
  if (typeof contents === 'number') return contents;

  const archive =
    source.type === 'stdin'
      ? 'the archive on stdin'
      : remoteText(source.display);
  let hashes: string[] | undefined;
  if (contents !== 'empty') {
    // An agent's approval is reused by a later run, and stdin can't be
    // checked against what it approved.
    if (source.type === 'stdin' && client.isAgent) {
      return failure(
        client,
        AGENT_REASON.CONFIRMATION_REQUIRED,
        `Can't import the archive on stdin into ${target.path} in drive ${target.drive}, which already has files in it. An approval can't cover stdin, since what's piped can change. Write the archive to a file and import it with --file <PATH>.`,
        2,
        { userActionRequired: true },
        [
          fileStep(
            client,
            project,
            [
              'import',
              target.drive,
              ...(target.path === '/' ? [] : [target.path]),
              '--file',
              '<FILE>',
            ],
            'Import the archive from a file'
          ),
        ]
      );
    }
    if (source.type === 'file') {
      // The approval covers these bytes; each piece is checked against its
      // hash as it's sent.
      output.spinner('Checking the archive');
      try {
        if (source.pieces.length === 1 && source.pieces[0].whole) {
          source.pieces = await planFilePieces(
            source.handle,
            source.size,
            pieceSize,
            { split: true }
          );
          // Only a file within 1 KiB of the largest piece can't stay whole.
          if (source.pieces.length !== 1) {
            return usageError(
              client,
              `Can't check ${archive} as one piece. Pass a smaller --piece-size, such as 1GB.`
            );
          }
        }
        hashes = await hashFilePieces(
          source.handle,
          source.pieces.slice(fromPiece - 1)
        );
      } catch (error) {
        if (error instanceof ArchiveError) {
          return failure(
            client,
            AGENT_REASON.INVALID_ARGUMENTS,
            `Can't import ${archive}. ${error.message}`,
            1
          );
        }
        if (!(error instanceof ArchiveChangedError)) throw error;
        return failure(
          client,
          AGENT_REASON.EFFECTS_CHANGED,
          `Can't import ${archive}. It changed while it was being read. Import it again once it's written.`,
          1
        );
      } finally {
        output.stopSpinner();
      }
    }
    // As in `files delete`, --confirm-name names only the path, so a project
    // picked by link files still has to be seen.
    const teamExplicit = await isTeamExplicit(client);
    const projectPinned =
      flags['--project'] === project.project.id ||
      (flags['--project'] !== undefined && teamExplicit) ||
      flags['--effects-digest'] !== undefined ||
      Boolean(getPlatformEnv('ORG_ID') && getPlatformEnv('PROJECT_ID'));
    const team = await teamSlug(client, project);
    const originalArgv = client.argv;
    const pinned = pinnedArgv(client, project.project.id, teamExplicit);
    client.setArgv(
      source.type === 'file' ? withAbsoluteFile(pinned, source.path) : pinned
    );
    let approval: Awaited<ReturnType<typeof requireApproval>>;
    try {
      approval = await requireApproval(
        client,
        importSubcommand.consequence,
        {
          kind: 'change',
          action: 'import an archive',
          noun: 'directory',
          identifier: 'path',
          target: target.path,
          // A continuation can't import into a drive recreated under the same
          // name, or another project's, or a different archive file.
          digest: effectsDigest({
            projectId: project.project.id,
            driveId,
            path: target.path,
            ifRevision: options.ifRevision,
            archive:
              source.type === 'stdin'
                ? '-'
                : { path: source.path, size: source.size, sha256: hashes },
            pieces: { size: pieceSize, from: fromPiece },
          }),
          effects: [
            team === project.org.id
              ? `Team: ${remoteText(team)}.`
              : `Team: ${remoteText(team)} (${remoteText(project.org.id)}).`,
            `Project: ${remoteText(project.project.name)} (${remoteText(project.project.id)}).`,
            contents === 'unchecked'
              ? `Unpacks ${archive} into ${target.path} in drive ${target.drive}. Live reads aren't available for the drive yet, so what's in ${target.path} wasn't checked.`
              : `Unpacks ${archive} into ${target.path} in drive ${target.drive}, which already has files in it.`,
            'Replaces any file or symbolic link at a path the archive also has. Directories are merged, not replaced.',
            piecesEffect(totalPieces, fromPiece, pieceSize),
            'Some effects cannot be undone.',
          ],
        },
        projectPinned ? flags : { ...flags, '--confirm-name': undefined },
        { canPrompt: source.type === 'file' }
      );
    } finally {
      client.setArgv(originalArgv);
    }
    if (!approval.approved) return approval.exitCode;
  }

  const where = `${target.path} in drive ${target.drive}`;
  const stream =
    source.type === 'stdin' ? new StreamPieces(client.stdin, pieceSize) : null;
  const landed: Landed[] = [];
  // Where the entries of the pieces that landed end on stdin.
  let streamEnd = 0;
  let ifRevision = options.ifRevision;
  let revision: string | null = null;
  // Whether the piece being sent matched its hash, when it has one.
  let matched: boolean | undefined;
  for (let number = fromPiece; ; number++) {
    let input: (() => Readable) | null;
    if (source.type === 'file') {
      const piece = source.pieces[number - 1];
      const hash = hashes?.[number - fromPiece];
      matched = hash === undefined ? undefined : false;
      input = piece
        ? () =>
            filePieceBody(source.handle, piece, hash, () => {
              matched = true;
            })
        : null;
    } else {
      try {
        const body = await stream!.next();
        input = body && (() => body);
      } catch (error) {
        return reportStreamError(client, error, {
          drive: target.drive,
          where,
          landed,
          streamEnd,
          failedPiece: number,
          retry: retryStep(client, project, target, source, {
            number,
            landed,
            pieceSize,
            ifRevision,
          }),
        });
      }
    }
    if (!input) break;
    if (
      options.ifRevision !== undefined &&
      landed.length &&
      landed[landed.length - 1].revision === null
    ) {
      return failure(
        client,
        AGENT_REASON.API_ERROR,
        `Can't import piece ${number} of ${archive} into ${where}. The Vercel API didn't return a revision for piece ${number - 1}, so piece ${number} can't be checked against it. ${landedSentence(landed, target.drive, stream ? streamEnd : undefined)}`,
        1,
        { pieces: landed, failedPiece: number },
        source.type === 'file'
          ? [
              retryStep(client, project, target, source, {
                number,
                landed,
                pieceSize,
                ifRevision: undefined,
              }),
            ]
          : []
      );
    }
    const label =
      totalPieces === 1 || (totalPieces === undefined && number === 1)
        ? undefined
        : `piece ${number}${totalPieces ? ` of ${totalPieces}` : ''}`;
    if (landed.length && !client.jsonMode) {
      const last = landed[landed.length - 1];
      output.log(
        `Imported piece ${last.number}${totalPieces ? ` of ${totalPieces}` : ''}${last.revision ? `. Revision ${remoteText(last.revision)}` : ''}.`
      );
    }
    output.spinner(label ? `Importing ${label}` : 'Importing archive');
    const sent = await sendPiece(
      client,
      project,
      target,
      input,
      ifRevision,
      () => matched !== false
    );
    if ('error' in sent) {
      const { error, readError } = sent;
      const applied = entriesApplied(error);
      const status = isAPIError(error) ? error.status : undefined;
      // A 4xx other than a timeout or a 429 changed nothing unless it counted
      // entries.
      const unchanged =
        readError === undefined &&
        (applied === 0 ||
          (applied === undefined &&
            status !== undefined &&
            status < 500 &&
            status !== 408 &&
            status !== 429));
      // Once part of a piece may have landed, the drive is past the revision,
      // so importing again can't pass --if-revision.
      const retry = retryStep(client, project, target, source, {
        number,
        landed,
        pieceSize,
        ifRevision: unchanged ? ifRevision : undefined,
      });
      const subject = label ? `${label} of ${archive}` : archive;
      const before = landedSentence(
        landed,
        target.drive,
        stream ? streamEnd : undefined
      );
      const current =
        applied === undefined
          ? `Part of it may already be in drive ${target.drive}.`
          : `${applied} ${applied === 1 ? 'entry' : 'entries'} ${label ? `of ${label} ` : ''}landed in drive ${target.drive} before it stopped.`;
      const data = {
        entriesApplied: applied ?? null,
        pieces: landed,
        failedPiece: number,
        ...(stream && { archiveBytesImported: streamEnd }),
      };
      if (readError instanceof UncheckedAnswerError) {
        return failure(
          client,
          AGENT_REASON.UNKNOWN_OUTCOME,
          `Can't confirm the import of ${subject} into ${where}. The Vercel API answered before all of it was sent and checked, so the file may have changed during the send.${before ? ` ${before}` : ''} ${current} Import it again from the start.`,
          1,
          { ...data, remote: 'unknown' },
          // Starting over is right whether or not the file changed.
          [
            retryStep(client, project, target, source, {
              number: 1,
              landed,
              pieceSize,
              ifRevision: undefined,
            }),
          ]
        );
      }
      if (readError instanceof ArchiveChangedError) {
        return failure(
          client,
          AGENT_REASON.EFFECTS_CHANGED,
          `Can't import ${subject} into ${where}. ${archive} changed after it was checked, so the import stopped before the end of ${label ?? 'the archive'}.${before ? ` ${before}` : ''} ${current}`,
          1,
          data,
          // The pieces of the changed file can fall elsewhere, so it's
          // imported again from the start.
          [
            retryStep(client, project, target, source, {
              number: 1,
              landed,
              pieceSize,
              ifRevision: undefined,
            }),
          ]
        );
      }
      if (readError instanceof ShortReadError) {
        return failure(
          client,
          AGENT_REASON.PARTIAL_FAILURE,
          `Can't import ${subject} into ${where}. ${readError.message}${before ? ` ${before}` : ''} ${current}`,
          1,
          data,
          // The pieces of the changed file can fall elsewhere, so it's
          // imported again from the start.
          [
            retryStep(client, project, target, source, {
              number: 1,
              landed,
              pieceSize,
              ifRevision: undefined,
            }),
          ]
        );
      }
      if (readError instanceof ArchiveError) {
        return failure(
          client,
          AGENT_REASON.PARTIAL_FAILURE,
          `Can't import ${subject} into ${where}. ${readError.message}${before ? ` ${before}` : ''} ${current}`,
          1,
          data
        );
      }
      if (readError !== undefined) {
        output.debug(`Reading the archive failed: ${readError}`);
        return failure(
          client,
          source.type === 'stdin'
            ? AGENT_REASON.STDIN_ERROR
            : AGENT_REASON.INCOMPLETE_OPERATION,
          `Couldn't read ${archive} to the end.${before ? ` ${before}` : ''} ${current} ${retry.when === 'Import the rest of the archive' ? 'Import the rest of it.' : 'Import it again.'}`,
          1,
          data,
          [retry]
        );
      }
      const code = isAPIError(error) ? error.code : undefined;
      if (
        code === 'revision_conflict' &&
        number > fromPiece &&
        options.ifRevision !== undefined
      ) {
        return failure(
          client,
          AGENT_REASON.CONFLICT,
          `Can't import ${subject} into ${where}. The drive changed after piece ${number - 1} landed, so the rest of the archive wasn't imported. ${before}`,
          1,
          {
            ...data,
            httpStatus: status,
            pending: isAPIError(error) && error.pending === true,
          },
          [
            retryStep(client, project, target, source, {
              number,
              landed,
              pieceSize,
              ifRevision: undefined,
            }),
          ]
        );
      }
      return reportImportError(client, error, {
        drive: target.drive,
        path: target.path,
        project,
        subject,
        label,
        before,
        current,
        applied,
        data,
        retry,
      });
    }
    revision =
      typeof sent.result?.revision === 'string' ? sent.result.revision : null;
    let covered: number;
    if (source.type === 'file') {
      const piece = source.pieces[number - 1];
      covered = piece.end - piece.start;
    } else {
      covered = stream!.end - stream!.start;
      streamEnd = stream!.end;
    }
    landed.push({ number, size: covered, revision });
    if (options.ifRevision !== undefined) ifRevision = revision ?? undefined;
  }
  const size = landed.reduce((total, piece) => total + piece.size, 0);
  const pieceRow =
    totalPieces === undefined
      ? landed.length > 1 && `${landed.length}`
      : fromPiece > 1
        ? `${fromPiece === totalPieces ? fromPiece : `${fromPiece} to ${totalPieces}`} of ${totalPieces}`
        : totalPieces > 1 && `${totalPieces}`;
  return writeChangeReceipt(
    client,
    project,
    true,
    {
      drive: target.drive,
      outcome: 'imported',
      target: target.path,
      rows: [
        ['Archive', archive],
        [
          fromPiece > 1 && totalPieces !== undefined
            ? `Size of piece${fromPiece === totalPieces ? ` ${fromPiece}` : `s ${fromPiece} to ${totalPieces}`}`
            : 'Size',
          `${bytes(size)} (${size} bytes)`,
        ],
        ...(pieceRow ? [['Pieces', pieceRow] as [string, string]] : []),
      ],
      result: {
        import: {
          drive: target.drive,
          path: target.path,
          size,
          pieces: landed,
        },
        input: source.type === 'stdin' ? null : source.path,
      },
    },
    revision
  );
}

/** The API answered before a checked piece was all sent and matched. */
class UncheckedAnswerError extends Error {}

async function sendPiece(
  client: Client,
  project: DriveProject,
  target: { drive: string; path: string },
  input: () => Readable,
  ifRevision: string | undefined,
  checked: () => boolean
): Promise<
  | { result: { revision?: unknown } | null }
  | { error: unknown; readError: unknown }
> {
  let readError: unknown;
  const body = (): Readable => {
    readError = undefined;
    const source = input();
    // Only the archive's own errors count, not the abort when the API answers
    // before the end of the body.
    source.once('error', error => {
      if (!isAbort(error)) readError ??= error;
    });
    const body = new PassThrough();
    pipeline(source, body, () => {});
    return body;
  };
  try {
    const result = await sendChange<{ revision?: unknown } | null>(
      client,
      project,
      target.drive,
      'import',
      {
        query: { path: target.path, ifRevision },
        body,
        headers: { 'content-type': 'application/x-tar' },
        // The API can answer 429 after part of the archive landed.
        resend: false,
      }
    );
    // The API can answer once it reads the end of an archive, before the
    // whole body was sent, so a piece that has a hash counts only once it
    // matched.
    // An answer can come before the end of a body that then failed to read.
    if (readError !== undefined) return { error: undefined, readError };
    if (!checked()) {
      return { error: undefined, readError: new UncheckedAnswerError() };
    }
    return { result };
  } catch (error) {
    return { error, readError };
  }
}

function piecesEffect(
  total: number | undefined,
  from: number,
  pieceSize: number
) {
  const flush =
    "flushes the drive after each one, which commits every change that isn't flushed yet. A failed piece leaves the pieces before it in the drive.";
  if (total === 1) {
    return "Flushes the drive, which commits every change that isn't flushed yet.";
  }
  if (total === undefined) {
    return `Imports it in pieces of up to ${bytes(pieceSize)}, one after another, and ${flush}`;
  }
  return from > 1
    ? `Imports pieces ${from} to ${total} of its ${total} pieces of up to ${bytes(pieceSize)}, one after another, and ${flush}`
    : `Imports it in ${total} pieces of up to ${bytes(pieceSize)}, one after another, and ${flush}`;
}

/** Says which pieces of this run landed, or nothing when none did. */
function landedSentence(
  landed: Landed[],
  drive: string,
  streamEnd: number | undefined
) {
  if (!landed.length) return '';
  const first = landed[0].number;
  const last = landed[landed.length - 1].number;
  const pieces =
    first === last
      ? `Piece ${first}`
      : `Pieces ${first} ${last === first + 1 ? 'and' : 'to'} ${last}`;
  const upTo =
    streamEnd === undefined ? '' : `, up to byte ${streamEnd} of the archive`;
  return `${pieces} landed in drive ${drive}${upTo}.`;
}

/**
 * The command that imports what's left: for a file, from the piece that
 * failed, and for stdin, which can't be read again, the whole archive from a
 * file.
 */
function retryStep(
  client: Client,
  project: DriveProject,
  target: { drive: string; path: string },
  source: Source,
  {
    number,
    landed,
    pieceSize,
    ifRevision,
  }: {
    number: number;
    landed: Landed[];
    pieceSize: number;
    ifRevision: string | undefined;
  }
) {
  const resume = source.type === 'file' && number > 1;
  return fileStep(
    client,
    project,
    [
      'import',
      target.drive,
      ...(target.path === '/' ? [] : [target.path]),
      '--file',
      source.type === 'stdin' ? '<FILE>' : source.path,
      ...(resume ? ['--from-piece', String(number)] : []),
      '--piece-size',
      String(pieceSize),
      ...(ifRevision === undefined || (source.type === 'stdin' && landed.length)
        ? []
        : ['--if-revision', ifRevision]),
    ],
    resume ? 'Import the rest of the archive' : 'Import the archive again'
  );
}

/**
 * Reports stdin that ended or broke at an entry's header, after the pieces
 * before it landed.
 */
function reportStreamError(
  client: Client,
  error: unknown,
  {
    drive,
    where,
    landed,
    streamEnd,
    failedPiece,
    retry,
  }: {
    drive: string;
    where: string;
    landed: Landed[];
    streamEnd: number;
    failedPiece: number;
    retry: ReturnType<typeof fileStep>;
  }
) {
  const before = landedSentence(landed, drive, streamEnd);
  const data = {
    pieces: landed,
    failedPiece:
      error instanceof ArchiveError && error.cutOff ? null : failedPiece,
    archiveBytesImported: streamEnd,
  };
  if (error instanceof ArchiveError) {
    return failure(
      client,
      landed.length
        ? AGENT_REASON.PARTIAL_FAILURE
        : AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import the archive on stdin into ${where}. ${error.message}${before ? ` ${before}` : ''}`,
      1,
      data
    );
  }
  output.debug(`Reading the archive failed: ${error}`);
  return failure(
    client,
    AGENT_REASON.STDIN_ERROR,
    `Couldn't read the archive on stdin to the end.${before ? ` ${before}` : ''} Import it again.`,
    1,
    data,
    [retry]
  );
}

/**
 * Checks the archive file before any request. The file is streamed, never
 * read into memory, so its size isn't limited here.
 */
async function checkSource(
  client: Client,
  file: string,
  pieceSize: number
): Promise<Source | number> {
  if (file === '-') return { type: 'stdin' };
  const path = resolve(client.cwd, file);
  try {
    const info = await stat(path);
    if (info.isDirectory()) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't import ${file}. It's a directory. Pack it into a tar archive, or pipe tar's output into --file -.`,
        1
      );
    }
    if (!info.isFile()) {
      return failure(
        client,
        AGENT_REASON.INVALID_ARGUMENTS,
        `Can't import ${file}. It isn't a regular file. Pipe it into --file - instead.`,
        1
      );
    }
    // Opened once, so a file renamed over the path later isn't what's sent.
    const handle = await open(path, 'r');
    let planned: Source | number;
    try {
      planned = await planSource(client, file, path, handle, pieceSize);
    } catch (error) {
      await handle.close();
      throw error;
    }
    if (typeof planned === 'number') await handle.close();
    return planned;
  } catch (error) {
    const code = isErrnoException(error) ? error.code : undefined;
    if (code === 'ENOENT') {
      return failure(
        client,
        AGENT_REASON.FILE_NOT_FOUND,
        `Couldn't find ${file}.`,
        1
      );
    }
    if (code === 'EACCES' || code === 'EPERM') {
      return failure(
        client,
        AGENT_REASON.PERMISSION_DENIED,
        `Can't read ${file}. Permission denied.`,
        1
      );
    }
    throw error;
  }
}

async function planSource(
  client: Client,
  file: string,
  path: string,
  handle: FileHandle,
  pieceSize: number
): Promise<Source | number> {
  const info = await handle.stat();
  if (!info.isFile()) {
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import ${file}. It isn't a regular file. Pipe it into --file - instead.`,
      1
    );
  }
  if (await isGzip(handle)) {
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import ${file}. It's compressed with gzip, and an import takes an uncompressed tar archive. Pipe it through gunzip -c into --file - instead.`,
      1
    );
  }
  if (info.size > pieceSize) output.spinner('Reading the archive');
  let pieces: FilePiece[];
  try {
    pieces = await planFilePieces(handle, info.size, pieceSize);
  } catch (error) {
    if (!(error instanceof ArchiveError)) throw error;
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import ${file}. ${error.message}`,
      1
    );
  }
  output.stopSpinner();
  return {
    type: 'file',
    path,
    display: relative(client.cwd, path) || path,
    size: info.size,
    pieces,
    handle,
  };
}

async function isGzip(handle: FileHandle) {
  const magic = new Uint8Array(2);
  const { bytesRead } = await handle.read(magic, 0, 2, 0);
  return bytesRead === 2 && magic[0] === 0x1f && magic[1] === 0x8b;
}

/**
 * Looks for anything in the directory the archive unpacks into, so an import
 * into a new or empty directory runs without an approval. Live reads can lag
 * the drive by up to about a minute, so it can miss files written in the last
 * minute; `--if-revision` guards against that.
 */
async function checkContents(
  client: Client,
  project: DriveProject,
  { drive, path }: { drive: string; path: string }
): Promise<Contents | number> {
  output.spinner('Checking the drive');
  try {
    const page = await client.fetch<{ entries?: unknown[] }>(
      driveFsPath(project, drive, 'list', { path, limit: '1' }),
      { accountId: project.org.id, redactUrl: true }
    );
    output.stopSpinner();
    return page.entries?.length ? 'occupied' : 'empty';
  } catch (error) {
    output.stopSpinner();
    const code = isAPIError(error) ? error.code : undefined;
    if (code === 'ENOENT') return 'empty';
    if (code === 'ENOTSUP') return 'unchecked';
    return reportFsError(client, error, {
      action: 'import into',
      drive,
      path,
      project,
    });
  }
}

/**
 * The continuation drops --cwd, so a relative --file would name another file
 * when it runs from another directory.
 */
function withAbsoluteFile(argv: string[], path: string): string[] {
  const end = argv.indexOf('--');
  return argv.map((arg, index) => {
    if (end !== -1 && index >= end) return arg;
    if (arg.startsWith('--file=')) return `--file=${path}`;
    return argv[index - 1] === '--file' ? path : arg;
  });
}

function isAbort(error: unknown) {
  const code = isErrnoException(error) ? error.code : undefined;
  return (
    code === 'ABORT_ERR' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

function entriesApplied(error: unknown): number | undefined {
  const applied = isAPIError(error) ? error.entriesApplied : undefined;
  return typeof applied === 'number' && Number.isSafeInteger(applied)
    ? applied
    : undefined;
}

/**
 * Reports a failed import. The drive saves an import as it goes, so a failed
 * piece can leave part of it in the drive, and importing it again is how to
 * finish it.
 */
function reportImportError(
  client: Client,
  error: unknown,
  {
    drive,
    path,
    project,
    subject,
    label,
    before,
    current,
    applied,
    data: base,
    retry,
  }: {
    drive: string;
    path: string;
    project: DriveProject;
    subject: string;
    label: string | undefined;
    before: string;
    current: string;
    applied: number | undefined;
    data: Record<string, unknown>;
    retry: ReturnType<typeof fileStep>;
  }
) {
  const apiError = isAPIError(error) ? error : undefined;
  const status = apiError?.status;
  const code = apiError?.code;
  const where = `${path} in drive ${drive}`;
  const data = { ...(status !== undefined && { httpStatus: status }), ...base };
  const remoteMessage =
    apiError && status !== undefined && status < 500 && apiError.serverMessage
      ? { remoteMessage: remoteText(apiError.serverMessage) }
      : {};
  const partial = (applied !== undefined && applied > 0) || before !== '';
  const landed = [before, current].filter(Boolean).join(' ');
  const again =
    retry.when === 'Import the rest of the archive'
      ? 'Import the rest of it.'
      : 'Import it again.';
  const of = label ? ` of ${label}` : '';
  if (status === 429) {
    const wait =
      typeof apiError?.retryAfterMs === 'number' && apiError.retryAfterMs > 0
        ? Math.ceil(apiError.retryAfterMs / 1000)
        : undefined;
    const said = [before, applied === 0 ? '' : current].filter(Boolean);
    return failure(
      client,
      AGENT_REASON.RATE_LIMITED,
      `Can't import ${subject} into ${where}. Too many requests to the Vercel API.${said.length ? ` ${said.join(' ')}` : ''} Try again in ${
        wait ? `${wait} second${wait === 1 ? '' : 's'}` : 'a few seconds'
      }.`,
      1,
      { ...data, ...(wait && { retryAfter: wait }) },
      [retry]
    );
  }
  if (status === 413) {
    return failure(
      client,
      AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import ${subject} into ${where}. It's larger than one import takes. ${landed} Import it in smaller pieces with --piece-size.`,
      1,
      data
    );
  }
  if (code === 'bad_request' && status === 400) {
    const said = [before, applied ? current : ''].filter(Boolean);
    return failure(
      client,
      partial ? AGENT_REASON.PARTIAL_FAILURE : AGENT_REASON.INVALID_ARGUMENTS,
      `Can't import ${subject} into ${where}. It isn't a valid tar archive, has an entry that an import doesn't take, or is past the limits of an import.${said.length ? ` ${said.join(' ')}` : ''}`,
      1,
      { ...data, ...remoteMessage }
    );
  }
  if (code === 'request_timeout' || status === 408) {
    return failure(
      client,
      partial ? AGENT_REASON.PARTIAL_FAILURE : AGENT_REASON.TIMEOUT,
      `The import${of} into ${where} timed out. The archive sent no data for 30 seconds, or the import ran for more than 60 minutes. ${landed} ${again}`,
      1,
      data,
      [retry]
    );
  }
  // A dropped connection or a 5xx can come after part of the piece landed,
  // and importing it again finishes it.
  if (status === undefined ? apiError === undefined : status >= 500) {
    if ((status === 503 || code === 'not_ready') && !applied && !before) {
      return reportFsError(client, error, {
        action: 'import into',
        drive,
        path,
        project,
        data,
        next: [retry],
      });
    }
    return failure(
      client,
      AGENT_REASON.UNKNOWN_OUTCOME,
      `The import${of} into ${where} stopped before it finished. ${landed} ${again}`,
      1,
      { ...data, remote: 'unknown' },
      [retry]
    );
  }
  return reportChangeError(client, error, {
    action: 'import into',
    drive,
    path,
    project,
    data: base,
    next: [retry],
  });
}
