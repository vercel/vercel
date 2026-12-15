export interface BuildahStorePaths {
  graphRoot: string;
  blobInfoCache: string;
}

export interface PrewarmOptions {
  graphRoot: string;
  buildahArgs: string[];
}

export interface ExtractOptions extends BuildahStorePaths {
  archive: string;
  prewarm: PrewarmOptions;
}

export interface RestoreOptions extends ExtractOptions {
  storeLock: string;
  marker: string;
}

export interface SaveOptions extends BuildahStorePaths {
  archive: string;
  stateDirectory: string;
  threads: number;
  buildahArgs: string[];
}

export interface CleanupOptions {
  record: string;
  buildahArgs: string[];
}

export interface PrewarmResult {
  durationMs: number;
  error?: string;
}

export type RestoreResult =
  | { status: 'hit'; bytes: number; prewarm: PrewarmResult }
  | { status: 'miss'; reason: string }
  | { status: 'warm' | 'skipped' };

export type SaveResult =
  | { status: 'saved' | 'unused' }
  | { status: 'skipped'; previous: 'saved' | 'unused' | 'failed' };

export type StoreCommandRequest =
  | { action: 'restore'; options: RestoreOptions }
  | { action: 'extract'; options: ExtractOptions }
  | { action: 'save'; options: SaveOptions }
  | { action: 'cleanup'; options: CleanupOptions };

export interface StoreCommandResults {
  restore: RestoreResult;
  extract: RestoreResult;
  save: SaveResult;
}
