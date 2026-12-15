import type Client from '../../util/client';
import { printError } from '../../util/error';
import output from '../../output-manager';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { emptyStoreSubcommand } from './command';
import { parseArguments } from '../../util/get-args';
import * as blob from '@vercel/blob';
import {
  blobOpts,
  getStoreIdFromAuth,
  type BlobRWToken,
} from '../../util/blob/token';
import { BlobEmptyStoreTelemetryClient } from '../../util/telemetry/commands/blob/store-empty';
import { getLinkedProject } from '../../util/projects/link';
import {
  formatStoreLabel,
  formatConnectedProjects,
} from '../../util/blob/confirm';
import { requireApproval } from '../../util/approval';

export default async function emptyStore(
  client: Client,
  argv: string[],
  auth: BlobRWToken
): Promise<number> {
  const telemetryClient = new BlobEmptyStoreTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(
    emptyStoreSubcommand.options
  );

  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const { flags } = parsedArgs;

  telemetryClient.trackCliOptionConfirmName(flags['--confirm-name']);
  telemetryClient.trackCliFlagYes(flags['--yes']);

  const storeId = getStoreIdFromAuth(auth);
  if (!storeId) {
    printError(
      'Could not resolve a Blob store ID from the provided credentials.'
    );
    return 1;
  }

  try {
    const link = await getLinkedProject(client, {
      allowOwnerLookupFallback: true,
    });
    const accountId = link.status === 'linked' ? link.org.id : undefined;

    const [storeResponse, connectionsResponse, initialList] = await Promise.all(
      [
        client.fetch<{ store: { name: string } }>(
          `/v1/storage/stores/${storeId}`,
          { method: 'GET', accountId }
        ),
        client.fetch<{
          connections: { project: { name: string } }[];
        }>(`/v1/storage/stores/${storeId}/connections`, {
          method: 'GET',
          accountId,
        }),
        blob.list({ ...blobOpts(auth), limit: 1 }),
      ]
    );

    const { name } = storeResponse.store;
    const { connections } = connectionsResponse;

    if (initialList.blobs.length === 0) {
      output.log('Store is already empty');
      return 0;
    }

    const connectedProjects = formatConnectedProjects(connections).trim();

    // The store comes from the credentials, not from an argument, so the
    // approval names its ID. Run again under other credentials, the same
    // approval names a different store and nothing is deleted.
    const approval = await requireApproval(
      client,
      emptyStoreSubcommand.consequence,
      {
        kind: 'empty',
        noun: 'Blob store',
        target: storeId,
        identifier: 'ID',
        effects: [
          `Deletes every blob in ${formatStoreLabel(name, storeId)}. The store itself stays.`,
          ...(connectedProjects ? [connectedProjects] : []),
          'This cannot be undone.',
        ],
      },
      flags,
      {
        // What people and scripts got before: an `error` document with exit 1
        // without a terminal, and exit 0 when they answer no.
        legacy: {
          stopExitCode: 1,
          stopStatus: 'error',
          declineExitCode: 0,
        },
      }
    );
    if (!approval.approved) {
      return approval.exitCode;
    }

    let totalDeleted = 0;
    let hasMore = true;

    while (hasMore) {
      output.spinner(`Deleting blobs... (${totalDeleted} deleted)`);

      const listResult = await blob.list({
        ...blobOpts(auth),
        limit: 1000,
      });

      if (listResult.blobs.length === 0) {
        hasMore = false;
        break;
      }

      const urls = listResult.blobs.map(b => b.url);
      await blob.del(urls, { ...blobOpts(auth) });
      totalDeleted += urls.length;
    }

    output.stopSpinner();
    output.success(`All blobs deleted (${totalDeleted} total)`);

    return 0;
  } catch (err) {
    printError(err);
    return 1;
  }
}
