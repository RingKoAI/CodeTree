/**
 * Central configuration for the CodeTree MCP server.
 *
 * Every tunable value lives here so the tool limits stay inspectable and the
 * environment overrides have a single source of truth.
 */

import fs from 'node:fs';

export const SERVER_NAME = 'codetree';

/** Version of the running package; read from package.json so releases stay in sync. */
export const SERVER_VERSION = readPackageVersion();

function readPackageVersion(): string {
  try {
    const raw = fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' && parsed.version.length > 0 ? parsed.version : '0.0.0';
  } catch {
    return '0.0.0';
  }
}

/** Hard bounds and defaults applied to every tool call. */
export const LIMITS = {
  minDepth: 1,
  maxDepth: 12,
  defaultDepth: 3,
  minEntries: 1,
  maxEntries: 5_000,
  defaultEntries: 400,
  minChars: 1_000,
  maxChars: 200_000,
  defaultOutlineChars: 24_000,
  defaultFileChars: 16_000,
  defaultSearchChars: 12_000,
  minSearchLimit: 1,
  maxSearchLimit: 200,
  defaultSearchLimit: 50,
  defaultGrepMatches: 200,
  maxGrepMatches: 2_000,
  maxContextLines: 10,
  maxFileBytes: 2 * 1024 * 1024,
  maxScanFiles: 20_000,
  maxScanDirs: 4_000,
  timeBudgetMs: 20_000,
  maxSymbolsPerFile: 2_000,
  maxReferences: 400,
  /** Detailed usage queries keep more occurrences before the hard cap. */
  maxDetailedReferences: 4_000,
  maxSignatures: 220,
  maxDocChars: 160,
  maxFileDocChars: 400,
  maxCacheBytes: 64 * 1024 * 1024,
  maxCacheFiles: 8_192,
} as const;

/** Child names that never contribute to an outline unless explicitly allowed. */
export const DEFAULT_EXCLUDES: readonly string[] = [
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'out',
  'coverage',
  'target',
  'vendor',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.idea',
  '.gradle',
  '.mvn',
  '.dart_tool',
  'Pods',
  '.dsh-acl-recovery',
];

/** Grammar WASM files required by the supported languages. */
export const REQUIRED_GRAMMARS: readonly string[] = [
  'tree-sitter-typescript.wasm',
  'tree-sitter-tsx.wasm',
  'tree-sitter-javascript.wasm',
  'tree-sitter-python.wasm',
  'tree-sitter-java.wasm',
  'tree-sitter-kotlin.wasm',
  'tree-sitter-go.wasm',
  'tree-sitter-rust.wasm',
  'tree-sitter-c.wasm',
  'tree-sitter-cpp.wasm',
  'tree-sitter-dart.wasm',
  'tree-sitter-swift.wasm',
];

/** Environment variable holding extra roots, separated by the platform delimiter. */
export const ENV_ROOTS = 'CODETREE_ROOTS';
/** Environment variable pointing at a directory with grammar WASM files. */
export const ENV_GRAMMAR_DIR = 'CODETREE_GRAMMAR_DIR';
/** Set to `1` to emit diagnostics on stderr. */
export const ENV_DEBUG = 'CODETREE_DEBUG';

/** Tool output budgets can be lowered for constrained clients. */
export const ENV_MAX_CHARS = 'CODETREE_MAX_CHARS';
