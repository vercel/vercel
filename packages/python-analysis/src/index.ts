/**
 * @vercel/python-analysis - Python package manifest discovery and analysis.
 *
 * This is the main entrypoint providing both runtime and type exports.
 * For types-only imports (to avoid bundling Zod), use '@vercel/python-analysis/types'.
 *
 * @module @vercel/python-analysis
 */

// =============================================================================
// AST Analysis (WASM-based Python parser using ruff_python_ast)
// =============================================================================

export {
  findAppOrHandler,
  containsTopLevelCallable,
  getStringConstant,
} from './semantic/entrypoints';

// =============================================================================
// Static import-graph analysis (WASM-based extraction + module resolution)
// =============================================================================

export { collectImportClosure, extractImports } from './semantic/import-graph';

export type {
  ImportClosureOptions,
  ImportClosureResult,
  ImportStmt,
} from './semantic/import-graph';

// =============================================================================
// Installed package analysis (WASM-based .dist-info parsing)
// =============================================================================

export type {
  Distribution,
  DistributionIndex,
  PackagePath,
  DirectUrlInfo,
} from './manifest/dist-metadata';

export { extendDistRecord, scanDistributions } from './manifest/dist-metadata';

// =============================================================================
// Package discovery (runtime + types)
// =============================================================================

export type {
  PythonConfig,
  PythonConfigs,
  PythonLockFile,
  PythonManifest,
  PythonManifestOrigin,
  PythonPackage,
  PythonVersionConfig,
} from './manifest/package';

export {
  discoverPythonPackage,
  PythonConfigKind,
  PythonLockFileKind,
  PythonManifestConvertedKind,
  PythonManifestKind,
} from './manifest/package';

// =============================================================================
// Manifest serialization utilities
// =============================================================================

export {
  createMinimalManifest,
  stringifyManifest,
  type CreateMinimalManifestOptions,
} from './manifest/serialize';

// =============================================================================
// uv.lock parsing and package classification
// =============================================================================

export type {
  ClassifyPackagesOptions,
  PackageClassification,
  UvLockFile,
  UvLockPackage,
  UvLockPackageSource,
  UvLockWheel,
} from './manifest/uv-lock-parser';

export {
  classifyPackages,
  isPrivatePackageSource,
  normalizePackageName,
  parseUvLock,
} from './manifest/uv-lock-parser';

// =============================================================================
// Wheel compatibility checking
// =============================================================================

export { evaluateMarker, isWheelCompatible } from './manifest/wheel-compat';

// =============================================================================
// Python selection (runtime + types)
// =============================================================================

export type {
  PythonSelectionResult,
  PythonVersionSelectionResult,
} from './manifest/python-selector';
export { selectPython, selectPythonVersion } from './manifest/python-selector';

// =============================================================================
// Errors
// =============================================================================

export { PythonAnalysisError } from './util/error';

// =============================================================================
// Schemas (runtime validation)
// =============================================================================

// PyProject schemas
export {
  LicenseObjectSchema,
  LicenseSchema,
  PersonSchema,
  PyProjectBuildSystemSchema,
  PyProjectDependencyGroupsSchema,
  PyProjectProjectSchema,
  PyProjectToolSectionSchema,
  PyProjectTomlSchema,
  ReadmeObjectSchema,
  ReadmeSchema,
  PyProjectToolVercelFastapiSectionSchema,
  PyProjectToolVercelFastapiStaticSectionSchema,
  PyProjectToolVercelSectionSchema,
} from './manifest/pyproject/schema';

// PyProject types (from source of truth)
export type {
  DependencyGroupEntry,
  DependencyGroupInclude,
  License,
  LicenseObject,
  Person,
  PyProjectBuildSystem,
  PyProjectDependencyGroups,
  PyProjectProject,
  PyProjectToml,
  PyProjectToolSection,
  Readme,
  ReadmeObject,
  PyProjectToolVercelFastapiSection,
  PyProjectToolVercelFastapiStaticSection,
  PyProjectToolVercelSection,
} from './manifest/pyproject/types';

// UV config schemas
export {
  UvConfigSchema,
  UvConfigWorkspaceSchema,
  UvIndexEntrySchema,
} from './manifest/uv-config/schema';

// UV config types (from source of truth)
export type {
  UvConfig,
  UvConfigWorkspace,
  UvIndexEntry,
} from './manifest/uv-config/types';

// Pipfile schemas
export {
  PipfileDependencyDetailSchema,
  PipfileDependencySchema,
  PipfileLikeSchema,
  PipfileLockLikeSchema,
  PipfileLockMetaSchema,
  PipfileSourceSchema,
} from './manifest/pipfile/schema';

// Pipfile types (from source of truth)
export type {
  PipfileDependency,
  PipfileDependencyDetail,
  PipfileLike,
  PipfileLockLike,
  PipfileLockMeta,
  PipfileSource,
} from './manifest/pipfile/types';

// Requirement schemas
export {
  DependencySourceSchema,
  HashDigestSchema,
  NormalizedRequirementSchema,
} from './manifest/requirement/schema';

// Requirement types (from source of truth)
export type {
  DependencySource,
  HashDigest,
  NormalizedRequirement,
} from './manifest/requirement/types';

// PEP 508 parsing and formatting
export { parsePep508 } from './manifest/pep508';

// =============================================================================
// Python specifier types (no schemas - internal types)
// =============================================================================

export {
  PythonBuild,
  PythonConstraint,
  PythonImplementation,
  PythonPlatformRequest,
  PythonRequest,
  PythonVariant,
  PythonVersion,
  PythonVersionRequest,
  UnknownPythonImplementation,
} from './manifest/python-specifiers';

export { parseRequirementsFile } from './manifest/requirements-txt-parser';
