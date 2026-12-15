import * as blob from '@vercel/blob';
import output from '../../output-manager';
import type Client from '../../util/client';
import { printError } from '../../util/error';
import { getFlagsSpecification } from '../../util/get-flags-specification';
import { parseArguments } from '../../util/get-args';
import { parseAccessFlag } from '../../util/blob/access';
import { blobOpts, type BlobRWToken } from '../../util/blob/token';
import { validateTtlDays } from '../../util/blob/ttl';
import {
  withWarnings,
  type DeprecatedOptionWarning,
} from '../../util/renamed-option';
import { resolveBlobValidUntil } from '../../util/blob/validity';
import {
  hasPresignUploadOnlyFlags,
  parseBlobOperation,
  PRESIGN_UPLOAD_ONLY_FLAGS_ERROR,
  type BlobOperation,
} from '../../util/blob/operations';
import { BlobPresignTelemetryClient } from '../../util/telemetry/commands/blob';
import { presignSubcommand } from './command';

function writePresignOutput(params: {
  client: Client;
  asJson: boolean | undefined;
  operation: BlobOperation;
  presignedUrl: string;
  validUntil?: number;
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined>;
}) {
  const { client, asJson, operation, presignedUrl, validUntil, warnings } =
    params;
  if (asJson) {
    client.stdout.write(
      `${JSON.stringify(
        withWarnings(
          {
            operation,
            presignedUrl,
            ...(validUntil !== undefined ? { validUntil } : {}),
          },
          warnings
        ),
        null,
        2
      )}\n`
    );
  } else {
    client.stdout.write(`${presignedUrl}\n`);
  }
}

export default async function presign(
  client: Client,
  argv: string[],
  auth: BlobRWToken,
  warnings: ReadonlyArray<DeprecatedOptionWarning | undefined> = []
): Promise<number> {
  const telemetryClient = new BlobPresignTelemetryClient({
    opts: {
      store: client.telemetryEventStore,
    },
  });

  const flagsSpecification = getFlagsSpecification(presignSubcommand.options);
  let parsedArgs: ReturnType<typeof parseArguments<typeof flagsSpecification>>;
  try {
    parsedArgs = parseArguments(argv, flagsSpecification);
  } catch (err) {
    printError(err);
    return 2;
  }

  const {
    flags,
    args: [pathname],
  } = parsedArgs;
  const {
    '--access': accessFlag,
    '--operation': operationFlag,
    '--delegation-token': delegationTokenFlag,
    '--client-signing-token': clientSigningTokenFlag,
    '--valid-until': validUntil,
    '--valid-for': validFor,
    '--if-match': ifMatch,
    '--allow-overwrite': allowOverwrite,
    '--add-random-suffix': addRandomSuffix,
    '--cache-control-max-age': cacheControlMaxAge,
    '--ttl-days': ttlDays,
    '--allowed-content-type': allowedContentTypes,
    '--maximum-size-in-bytes': maximumSizeInBytes,
    '--json': asJson,
  } = flags;

  const ttlDaysError = validateTtlDays(ttlDays);
  if (ttlDaysError) {
    printError(ttlDaysError);
    return 2;
  }

  if (!pathname) {
    output.error('Missing required argument: pathname');
    return 2;
  }

  const access = parseAccessFlag(accessFlag);
  if (!access) {
    return 1;
  }

  const operation = parseBlobOperation(operationFlag);
  if (!operation) {
    return 1;
  }

  const validity = resolveBlobValidUntil({ validUntil, validFor });
  if (validity.error) {
    output.error(validity.error);
    return 1;
  }

  if (Boolean(delegationTokenFlag) !== Boolean(clientSigningTokenFlag)) {
    output.error(
      'The --delegation-token and --client-signing-token options must be passed together. Pass both, or pass neither to issue a token automatically.'
    );
    return 1;
  }

  if (
    operation !== 'put' &&
    hasPresignUploadOnlyFlags({
      allowedContentTypes,
      maximumSizeInBytes,
      allowOverwrite,
      addRandomSuffix,
      cacheControlMaxAge,
      ttlDays,
    })
  ) {
    output.error(PRESIGN_UPLOAD_ONLY_FLAGS_ERROR);
    return 1;
  }

  if (operation === 'get' || operation === 'head') {
    if (ifMatch) {
      output.error(
        'The --if-match option can only be used with --operation put or --operation delete.'
      );
      return 1;
    }
  }

  telemetryClient.trackCliArgumentPathname(pathname);
  telemetryClient.trackCliOptionAccess(accessFlag);
  telemetryClient.trackCliOptionOperation(operationFlag);
  telemetryClient.trackCliOptionDelegationToken(delegationTokenFlag);
  telemetryClient.trackCliOptionClientSigningToken(clientSigningTokenFlag);
  telemetryClient.trackCliOptionValidUntil(validUntil);
  telemetryClient.trackCliOptionValidFor(validFor);
  telemetryClient.trackCliOptionIfMatch(ifMatch);
  telemetryClient.trackCliFlagAllowOverwrite(allowOverwrite);
  telemetryClient.trackCliFlagAddRandomSuffix(addRandomSuffix);
  telemetryClient.trackCliOptionCacheControlMaxAge(cacheControlMaxAge);
  telemetryClient.trackCliOptionTtlDays(ttlDays);
  telemetryClient.trackCliOptionAllowedContentType(allowedContentTypes);
  telemetryClient.trackCliOptionMaximumSizeInBytes(maximumSizeInBytes);
  telemetryClient.trackCliFlagJson(asJson);

  try {
    output.debug('Generating presigned URL');
    output.spinner('Generating presigned URL');

    const signedToken =
      delegationTokenFlag && clientSigningTokenFlag
        ? {
            delegationToken: delegationTokenFlag,
            clientSigningToken: clientSigningTokenFlag,
          }
        : await blob.issueSignedToken({
            ...blobOpts(auth),
            pathname,
            operations: [operation],
            validUntil: validity.validUntil,
            ...(operation === 'put'
              ? {
                  allowedContentTypes,
                  maximumSizeInBytes,
                }
              : {}),
          });

    const presigned = await blob.presignUrl(
      {
        delegationToken: signedToken.delegationToken,
        clientSigningToken: signedToken.clientSigningToken,
      },
      {
        operation,
        pathname,
        access,
        validUntil: validity.validUntil,
        ...(operation === 'put'
          ? {
              allowedContentTypes,
              maximumSizeInBytes,
              allowOverwrite,
              addRandomSuffix,
              cacheControlMaxAge,
              ttlDays,
              ifMatch,
            }
          : operation === 'delete'
            ? { ifMatch }
            : {}),
      }
    );

    output.stopSpinner();

    writePresignOutput({
      client,
      asJson,
      operation,
      presignedUrl: presigned.presignedUrl,
      validUntil:
        ('validUntil' in signedToken ? signedToken.validUntil : undefined) ??
        validity.validUntil,
      warnings,
    });
    return 0;
  } catch (err) {
    output.stopSpinner();
    printError(err);
    return 1;
  }
}
