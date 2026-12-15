import { TelemetryClient } from '../..';
import type { TelemetryMethods } from '../../types';
import type * as commands from '../../../../commands/drives/command';

type Methods<K extends keyof typeof commands> = TelemetryMethods<
  (typeof commands)[K]
>;

export interface DrivesFlags {
  '--drive'?: string;
  '--project'?: string;
  '--json'?: boolean;
  '--limit'?: number;
  '--next'?: string;
  '--name-prefix'?: string;
  '--sort-by'?: string;
  '--sort-order'?: string;
  '--max-size'?: string;
  '--region'?: string;
  '--confirm-name'?: string | string[];
  '--effects-digest'?: string;
  '--recursive'?: boolean;
  '--snapshot'?: string;
  '--output'?: string;
  '--force'?: boolean;
  '--since-snapshot'?: string;
  '--file'?: string;
  '--mode'?: string;
  '--if-revision'?: string;
  '--no-flush'?: boolean;
  '--piece-size'?: string;
  '--from-piece'?: number;
}

export class DrivesTelemetryClient
  extends TelemetryClient
  implements
    Methods<'drivesCommand'>,
    Methods<'listSubcommand'>,
    Methods<'getOrCreateSubcommand'>,
    Methods<'forkSubcommand'>,
    Methods<'deleteSubcommand'>,
    Methods<'snapshotSubcommand'>,
    Methods<'snapshotsSubcommand'>,
    Methods<'snapshotListSubcommand'>,
    Methods<'snapshotForkSubcommand'>,
    Methods<'snapshotDeleteSubcommand'>,
    Methods<'filesSubcommand'>,
    Methods<'filesListSubcommand'>,
    Methods<'filesInspectSubcommand'>,
    Methods<'filesDownloadSubcommand'>,
    Methods<'exportSubcommand'>,
    Methods<'importSubcommand'>,
    Methods<'filesUploadSubcommand'>,
    Methods<'filesDeleteSubcommand'>,
    Methods<'filesRenameSubcommand'>,
    Methods<'filesFlushSubcommand'>,
    Methods<'mountSubcommand'>
{
  trackSubcommand(subcommand: string, value: string) {
    this.trackCliSubcommand({ subcommand, value });
  }

  trackCliSubcommandList = (value: string) =>
    this.trackSubcommand('list', value);
  trackCliSubcommandGetOrCreate = (value: string) =>
    this.trackSubcommand('get-or-create', value);
  trackCliSubcommandFork = (value: string) =>
    this.trackSubcommand('fork', value);
  trackCliSubcommandDelete = (value: string) =>
    this.trackSubcommand('delete', value);
  trackCliSubcommandSnapshot = (value: string) =>
    this.trackSubcommand('snapshot', value);
  trackCliSubcommandSnapshots = (value: string) =>
    this.trackSubcommand('snapshots', value);
  trackCliSubcommandFiles = (value: string) =>
    this.trackSubcommand('files', value);
  trackCliSubcommandInspect = (value: string) =>
    this.trackSubcommand('inspect', value);
  trackCliSubcommandDownload = (value: string) =>
    this.trackSubcommand('download', value);
  trackCliSubcommandExport = (value: string) =>
    this.trackSubcommand('export', value);
  trackCliSubcommandImport = (value: string) =>
    this.trackSubcommand('import', value);
  trackCliSubcommandMount = (value: string) =>
    this.trackSubcommand('mount', value);
  trackCliSubcommandUpload = (value: string) =>
    this.trackSubcommand('upload', value);
  trackCliSubcommandRename = (value: string) =>
    this.trackSubcommand('rename', value);
  trackCliSubcommandFlush = (value: string) =>
    this.trackSubcommand('flush', value);
  trackCliArgumentName = (value?: string | string[]) =>
    this.trackCliArgument({
      arg: 'name',
      value: value?.length ? this.redactedValue : undefined,
    });
  trackCliArgumentDrive = (value?: string) =>
    this.trackCliArgument({
      arg: 'drive',
      value: value && this.redactedValue,
    });
  trackCliArgumentSnapshot = (value?: string) =>
    this.trackCliArgument({
      arg: 'snapshot',
      value: value && this.redactedValue,
    });
  trackCliArgumentPath = (value?: string) =>
    this.trackCliArgument({
      arg: 'path',
      value: value && this.redactedValue,
    });
  trackCliArgumentDir = (value?: string) =>
    this.trackCliArgument({
      arg: 'dir',
      value: value && this.redactedValue,
    });
  trackCliArgumentFrom = (value?: string) =>
    this.trackCliArgument({
      arg: 'from',
      value: value && this.redactedValue,
    });
  trackCliArgumentTo = (value?: string) =>
    this.trackCliArgument({
      arg: 'to',
      value: value && this.redactedValue,
    });
  trackCliOptionSnapshot = (value?: string) =>
    this.trackRedactedCliOption('snapshot', value);
  trackCliOptionSinceSnapshot = (value?: string) =>
    this.trackRedactedCliOption('since-snapshot', value);
  trackCliFlagRecursive = (value?: boolean) => {
    if (value) this.trackCliFlag('recursive');
  };
  trackCliOptionOutput = (value?: string) => {
    if (value === undefined) return;
    this.trackCliOption({
      option: 'output',
      value: value === '-' ? '-' : this.redactedValue,
    });
  };
  trackCliFlagForce = (value?: boolean) => {
    if (value) this.trackCliFlag('force');
  };
  trackCliOptionFile = (value?: string) => {
    if (value === undefined) return;
    this.trackCliOption({
      option: 'file',
      value: value === '-' ? '-' : this.redactedValue,
    });
  };
  trackCliOptionMode = (value?: string) =>
    this.trackRedactedCliOption('mode', value);
  trackCliOptionIfRevision = (value?: string) =>
    this.trackRedactedCliOption('if-revision', value);
  trackCliFlagNoFlush = (value?: boolean) => {
    if (value) this.trackCliFlag('no-flush');
  };
  trackCliOptionPieceSize = (value?: string) =>
    this.trackRedactedCliOption('piece-size', value);
  trackCliOptionFromPiece = (value?: number) =>
    this.trackRedactedCliOption(
      'from-piece',
      value === undefined ? undefined : String(value)
    );
  trackCliOptionNamePrefix = (value?: string) =>
    this.trackRedactedCliOption('name-prefix', value);
  trackCliOptionDrive = (value?: string) =>
    this.trackRedactedCliOption('drive', value);
  trackCliOptionSortBy = (value?: string) =>
    this.trackRedactedCliOption('sort-by', value);
  trackCliOptionSortOrder = (value?: string) =>
    this.trackRedactedCliOption('sort-order', value);
  trackCliOptionNext = (value?: string) =>
    this.trackRedactedCliOption('next', value);
  trackCliOptionMaxSize = (value?: string) =>
    this.trackRedactedCliOption('max-size', value);
  trackCliOptionRegion = (value?: string) =>
    this.trackRedactedCliOption('region', value);
  trackCliOptionConfirmName = (value?: string | string[]) =>
    this.trackRedactedCliOption(
      'confirm-name',
      Array.isArray(value) ? value.join(',') : value
    );
  trackCliOptionEffectsDigest = (value?: string) =>
    this.trackRedactedCliOption('effects-digest', value);
  trackCliOptionLimit = (value?: number) =>
    this.trackRedactedCliOption(
      'limit',
      value === undefined ? undefined : String(value)
    );
  trackCliFlagJson = (value?: boolean) => {
    if (value) this.trackCliFlag('json');
  };

  trackOptions(flags: DrivesFlags) {
    this.trackCliOptionDrive(flags['--drive']);
    this.trackCliOptionProject(flags['--project']);
    this.trackCliFlagJson(flags['--json']);
    this.trackCliOptionLimit(flags['--limit']);
    this.trackCliOptionNext(flags['--next']);
    this.trackCliOptionNamePrefix(flags['--name-prefix']);
    this.trackCliOptionSortBy(flags['--sort-by']);
    this.trackCliOptionSortOrder(flags['--sort-order']);
    this.trackCliOptionMaxSize(flags['--max-size']);
    this.trackCliOptionRegion(flags['--region']);
    this.trackCliOptionConfirmName(flags['--confirm-name']);
    this.trackCliOptionEffectsDigest(flags['--effects-digest']);
    this.trackCliFlagRecursive(flags['--recursive']);
    this.trackCliOptionSnapshot(flags['--snapshot']);
    this.trackCliOptionSinceSnapshot(flags['--since-snapshot']);
    this.trackCliOptionOutput(flags['--output']);
    this.trackCliFlagForce(flags['--force']);
    this.trackCliOptionFile(flags['--file']);
    this.trackCliOptionMode(flags['--mode']);
    this.trackCliOptionIfRevision(flags['--if-revision']);
    this.trackCliFlagNoFlush(flags['--no-flush']);
    this.trackCliOptionPieceSize(flags['--piece-size']);
    this.trackCliOptionFromPiece(flags['--from-piece']);
  }
}
