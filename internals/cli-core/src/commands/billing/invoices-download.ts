import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { isErrnoException } from '@vercel/error-utils';
import type Client from '../../util/client';
import output from '../../output-manager';
import { AGENT_REASON } from '../../util/agent-output-constants';
import fetch, { type Response } from '../../util/fetch';
import { quoteArg } from '../../util/flags/quote-arg';
import { getNetworkFailureCause } from '../../util/network-error';
import { printAlignedLabel } from '../../util/output/print-aligned-label';
import { invoicesDownloadSubcommand } from './command';
import * as api from './invoices-api';

const SAFE_FILENAME = /^[A-Za-z0-9._-]+$/;
const PDF_TIMEOUT_SECONDS = 60;

const SAVE_FAILURE_CAUSES: Record<string, string> = {
  EACCES: 'Permission denied.',
  EPERM: 'Permission denied.',
  EEXIST: 'Part of the path is a file, not a directory.',
  ENOTDIR: 'Part of the path is a file, not a directory.',
  ENOSPC: 'The disk is full.',
  EROFS: 'The file system is read-only.',
};

/** `vercel billing invoices download <invoice>` */
export default async function download(client: Client, argv: string[]) {
  const { name: usage, options } = invoicesDownloadSubcommand;
  const parsed = api.parse(client, argv, options);
  if (typeof parsed === 'number') return parsed;
  const { args, flags, asJson, telemetry } = parsed;
  const invoiceId = api.invoiceIdArg(client, args, usage);
  if (typeof invoiceId === 'number') return invoiceId;
  telemetry.trackCliArgumentInvoice(invoiceId);

  const outputFlag = flags['--output'];
  const toStdout = outputFlag === '-';
  if (outputFlag === '') {
    return api.usageError(client, '--output must be a file path.', usage);
  }
  if (toStdout && asJson) {
    return api.usageError(client, "Can't use --json with --output -.", usage);
  }
  if (outputFlag && !toStdout && (await exists(client, outputFlag))) {
    return fileExists(client, invoiceId, outputFlag);
  }

  const owner = await api.resolveOwner(client);
  if (typeof owner === 'number') return owner;

  let invoice: api.Invoice;
  try {
    if (!asJson) output.spinner(`Fetching invoice ${invoiceId}`);
    invoice = await api.fetchInvoice(client, owner.teamId, invoiceId);
  } catch (err) {
    return api.reportInvoiceError(client, err, invoiceId, owner.contextName);
  }

  if (!invoice.pdfDownloadUrl) {
    return api.failure(
      client,
      AGENT_REASON.CONFLICT,
      `Can't download invoice ${invoiceId}. It has no PDF until it's finalized.`,
      { command: `inspect ${invoiceId}`, when: 'See the invoice' }
    );
  }

  const invoiceNumber = invoice.invoiceNumber;
  const defaultFilename =
    invoiceNumber && SAFE_FILENAME.test(invoiceNumber)
      ? `${invoiceNumber}.pdf`
      : `${invoiceId}.pdf`;
  const destination = outputFlag ?? defaultFilename;
  if (!toStdout && !outputFlag && (await exists(client, destination))) {
    return fileExists(client, invoiceId, destination);
  }

  const downloadAgain = {
    command: `download ${invoiceId}${outputFlag ? ` --output=${quoteArg(outputFlag)}` : ''}`,
    when: 'Download it again',
  };
  let pdf: Uint8Array;
  let response: Response | undefined;
  try {
    if (!asJson) output.spinner(`Downloading invoice ${invoiceId}`);
    response = await fetch(invoice.pdfDownloadUrl, {
      signal: AbortSignal.timeout(PDF_TIMEOUT_SECONDS * 1000),
    });
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return api.failure(
        client,
        AGENT_REASON.API_ERROR,
        `Failed to download the PDF for invoice ${invoiceId}. The file host returned an error.`,
        downloadAgain,
        1,
        { httpStatus: response.status }
      );
    }
    pdf = new Uint8Array(await response.arrayBuffer());
    output.stopSpinner();
  } catch (err) {
    const timedOut = err instanceof Error && err.name === 'TimeoutError';
    const cause = timedOut
      ? `The download took longer than ${PDF_TIMEOUT_SECONDS} seconds.`
      : getNetworkFailureCause(err);
    if (!cause) {
      output.debug(`PDF download failed: ${err}`);
      return api.failure(
        client,
        AGENT_REASON.API_ERROR,
        `Failed to download the PDF for invoice ${invoiceId}.`,
        downloadAgain
      );
    }
    const { host } = new URL(invoice.pdfDownloadUrl);
    return api.failure(
      client,
      AGENT_REASON.NETWORK_ERROR,
      response
        ? `Failed to download the PDF for invoice ${invoiceId}. ${cause}`
        : `Couldn't reach ${host}. ${cause}`,
      downloadAgain
    );
  }

  if (toStdout) {
    client.stdout.write(pdf);
    return 0;
  }

  const path = resolve(client.cwd, destination);
  const displayPath = relative(client.cwd, path) || path;
  const temporaryPath = join(
    dirname(path),
    `.${basename(path)}.${randomUUID()}.tmp`
  );
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(temporaryPath, pdf, { flag: 'wx' });
    // Unlike rename(), link() fails when the destination exists, so a file
    // created during the download is never replaced. Filesystems without hard
    // links get an exclusive copy instead.
    await link(temporaryPath, path).catch(err => {
      if (isErrnoException(err) && err.code === 'EEXIST') throw err;
      return copyFile(temporaryPath, path, constants.COPYFILE_EXCL);
    });
  } catch (err) {
    const errno = isErrnoException(err) ? err : undefined;
    // From mkdir, EEXIST means a parent path is a file, not that the PDF exists.
    if (errno?.code === 'EEXIST' && errno.syscall !== 'mkdir') {
      return fileExists(client, invoiceId, destination);
    }
    const cause =
      errno?.code && Object.hasOwn(SAVE_FAILURE_CAUSES, errno.code)
        ? ` ${SAVE_FAILURE_CAUSES[errno.code]}`
        : '';
    return api.failure(
      client,
      AGENT_REASON.WRITE_FAILED,
      `Failed to save invoice ${invoiceId} to ${displayPath}.${cause}`,
      {
        command: `download ${invoiceId} --output <PATH>`,
        when: 'Choose another file',
      }
    );
  } finally {
    // A leftover temp file must not turn a saved download into a failure.
    await rm(temporaryPath, { force: true }).catch(() => undefined);
  }

  if (asJson) {
    const result = {
      invoice: { id: invoice.id, invoiceNumber },
      file: { path, size: pdf.byteLength },
      outcome: 'downloaded',
    };
    client.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return 0;
  }
  printAlignedLabel('Downloaded', displayPath, { gutter: '✓' });
  if (!client.stdout.isTTY) client.stdout.write(`${path}\n`);
  return 0;
}

async function exists(client: Client, path: string): Promise<boolean> {
  try {
    await lstat(resolve(client.cwd, path));
    return true;
  } catch {
    return false;
  }
}

function fileExists(client: Client, invoiceId: string, path: string) {
  return api.failure(
    client,
    AGENT_REASON.CONFLICT,
    `Can't download invoice ${invoiceId}. ${path} already exists.`,
    {
      command: `download ${invoiceId} --output <PATH>`,
      when: 'Choose another file',
    }
  );
}
