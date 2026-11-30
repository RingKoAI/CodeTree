/**
 * Outline data model shared by parsers, renderers and tools.
 */

export const LANGUAGE_IDS = [
  'typescript',
  'tsx',
  'javascript',
  'python',
  'java',
  'kotlin',
  'go',
  'rust',
  'c',
  'cpp',
  'dart',
  'swift',
] as const;

export type LanguageId = (typeof LANGUAGE_IDS)[number];

/** Symbol categories emitted by the language extractors. */
export type SymbolKind =
  | 'namespace'
  | 'module'
  | 'class'
  | 'interface'
  | 'trait'
  | 'record'
  | 'enum'
  | 'type'
  | 'annotation'
  | 'object'
  | 'function'
  | 'method'
  | 'constructor'
  | 'getter'
  | 'setter'
  | 'property'
  | 'field'
  | 'constant'
  | 'variable';

export const ALL_SYMBOL_KINDS: readonly SymbolKind[] = [
  'namespace',
  'module',
  'class',
  'interface',
  'trait',
  'record',
  'enum',
  'type',
  'annotation',
  'object',
  'function',
  'method',
  'constructor',
  'getter',
  'setter',
  'property',
  'field',
  'constant',
  'variable',
];

export type Visibility = 'public' | 'protected' | 'private' | 'internal' | 'package';

/** How a declaration refers to another type or module. */
export type ReferenceKind =
  | 'import'
  | 'require'
  | 'extends'
  | 'implements'
  | 'field'
  | 'param'
  | 'return'
  | 'type'
  | 'new'
  | 'call';

export interface Reference {
  kind: ReferenceKind;
  /** Name as written, e.g. `OrderRepo` or a default import such as `fs`. */
  name: string;
  /** Module specifier or qualified name as written: `./repo/order`, `com.acme.repo.OrderRepo`. */
  source?: string;
  /** Local binding when it differs from the imported name (`import { A as B }`). */
  alias?: string;
  /** 1-based line where the reference appears. */
  line: number;
  /** Workspace-relative path of the declaration, when it resolves inside the project. */
  path?: string;
  /** True when the target is outside the workspace (JDK, Kotlin stdlib, node_modules). */
  external?: boolean;
  /** True for runtime/dynamic edges: `import()`, `require()`, `Class.forName`, `importlib`. */
  dynamic?: boolean;
}

/** Reference array with optional truncation metadata for detailed queries. */
export type ReferenceList = Reference[] & {
  referencesTruncated?: boolean;
  referenceLimit?: number;
  totalReferences?: number;
};

export interface SymbolNode {
  kind: SymbolKind;
  name: string;
  /** Declaration text without the body, whitespace collapsed and bounded. */
  signature: string;
  /** First sentence or paragraph of the attached documentation comment. */
  doc?: string;
  /** 1-based inclusive start line. */
  startLine: number;
  /** 1-based inclusive end line. */
  endLine: number;
  /** TypeScript/JavaScript `export`, Java/Kotlin public API. */
  exported?: boolean;
  visibility?: Visibility;
  /** True when the symbol is only a container for methods (e.g. a Rust impl without its type). */
  synthetic?: boolean;
  children?: SymbolNode[];
}

export interface FileOutline {
  /** Canonical absolute path. */
  path: string;
  language: LanguageId;
  symbols: SymbolNode[];
  /** Cross-file and cross-type references found in this file. */
  references: ReferenceList;
  bytes: number;
  lines: number;
  /** True when the per-file reference cap was reached and rows were dropped. */
  referencesTruncated?: boolean;
  /** Non-fatal parse problem, surfaced to the caller instead of hidden. */
  error?: string;
  /** Count of tree-sitter `ERROR` nodes found while parsing. */
  syntaxErrors: number;
  parsedAt: number;
}

export interface FileStatFingerprint {
  mtimeMs: number;
  size: number;
}
