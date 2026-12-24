export {
  builderToFrameworks,
  detectBuilders,
  detectOutputDirectory,
  detectApiDirectory,
  detectApiExtensions,
  getProxyBuilder,
  validateProxyConfig,
  validateProxy,
  resolveProxy,
  validateResolvedProxy,
  type Options as DetectBuildersOptions,
  type ProxyConfig,
  type ResolvedProxy,
} from './detect-builders';
export {
  detectServices,
  generateServiceRewrites,
  generateServicesRoutes,
} from './services/detect-services';
export { detectDaemons } from './services/detect-daemons';
export {
  resolveAllConfiguredServicesV2,
  resolveConfiguredServiceV2,
  validateServiceConfigV2,
} from './services/resolve-v2';
export { resolveAllConfiguredServices } from './services/resolve';
export {
  hasLegacyServicesConfig,
  migrateExperimentalServices,
  planExperimentalServicesMigration,
} from './services/migrate';
export type {
  ExperimentalServicesMigrationPlan,
  LegacyServicesConfig,
  MigrateExperimentalServicesOptions,
  ServicesMigrationNote,
} from './services/migrate';
export {
  isExperimentalService,
  isExperimentalServiceV2,
} from '@vercel/build-utils';
export { autoDetectServices } from './services/auto-detect';
export type {
  AutoDetectOptions,
  AutoDetectResult,
} from './services/auto-detect';
export {
  isStaticBuild,
  isRouteOwningBuilder,
  INTERNAL_SERVICE_PREFIX,
  getInternalServiceFunctionPath,
  getInternalServiceCronPath,
  getInternalServiceCronPathPrefix,
  getInternalServiceWorkerPath,
  getInternalServiceWorkerPathPrefix,
} from './services/utils';
export type {
  DetectServicesOptions,
  DetectServicesResult,
  DetectServicesSource,
  InferredServiceConfig,
  InferredServicesConfig,
  ResolvedServicesResult,
  InferredServicesResult,
  ResolvedService,
  Service,
  ExperimentalService,
  ExperimentalServiceV2,
  ExperimentalServiceV2Config,
  ExperimentalServicesV2,
  ExperimentalServiceV2Binding,
  ServiceBinding,
  ServiceConfig,
  Services,
  ServicesRoutes,
  ServiceDetectionError,
  ConfiguredServices,
  ConfiguredServicesType,
  DetectedDaemon,
} from './services/types';
export { detectFileSystemAPI } from './detect-file-system-api';
export {
  detectFramework,
  detectFrameworks,
  detectFrameworkRecord,
  detectFrameworkVersion,
} from './detect-framework';
export { getProjectPaths } from './get-project-paths';
export { DetectorFilesystem } from './detectors/filesystem';
export { LocalFileSystemDetector } from './detectors/local-file-system-detector';
export { workspaceManagers } from './workspaces/workspace-managers';
export {
  getWorkspaces,
  GetWorkspaceOptions,
  Workspace,
  WorkspaceType,
} from './workspaces/get-workspaces';
export {
  getWorkspacePackagePaths,
  GetWorkspacePackagePathsOptions,
} from './workspaces/get-workspace-package-paths';
export {
  resolveWorkspacePackageTargets,
  type WorkspacePackageTarget,
} from './workspaces/resolve-workspace-package-targets';
export { monorepoManagers } from './monorepos/monorepo-managers';
export { isOfficialRuntime, isStaticRuntime } from './is-official-runtime';
export { packageManagers } from './package-managers/package-managers';
export * from './monorepos/get-monorepo-default-settings';
export { REGEX_NON_VERCEL_PLATFORM_FILES } from './detect-builders';
export { detectInstrumentation } from './detect-instrumentation';
