/**
 * `outline` tool: the implementation tree for a directory or a single file.
 */

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

import { DEFAULT_EXCLUDES, LIMITS } from '../config.js';
import { ToolError } from '../errors.js';
import { ALL_SYMBOL_KINDS, LANGUAGE_IDS, type LanguageId, type Reference, type SymbolKind, type SymbolNode } from '../model/outline.js';
import { languageForFile, supportedExtensions } from '../parse/registry.js';
import { ProjectIndex, resolveFileReferences } from '../refs/project-index/index.js';
import { collectOutlines } from '../render/collect.js';
import { renderJson } from '../render/json.js';
import { renderTree } from '../render/tree.js';
import { scanDirectory, type DirNode, type FileNode, type ScanOptions, type ScanResult } from '../scan/walker.js';
import { displayPath, resolveRequestedPath } from '../util/paths.js';
import type { ToolContext } from './context.js';
import { textResult } from './result.js';

const LANGUAGE_VALUES = LANGUAGE_IDS;

const symbolKindSchema = z.enum(ALL_SYMBOL_KINDS as unknown as [SymbolKind, ...SymbolKind[]]);

export const outlineInputSchema = {
  path: z
    .string()
    .max(4_096)
    .optional()
    .describe('Directory or single file to outline, relative to a configured root. Defaults to the server working directory.'),
  depth: z
    .number()
    .int()
    .min(LIMITS.minDepth)
    .max(LIMITS.maxDepth)
    .optional()
    .describe(`Directory levels to expand below the start path (default ${LIMITS.defaultDepth}, max ${LIMITS.maxDepth}).`),
  max_entries: z
    .number()
    .int()
    .min(LIMITS.minEntries)
    .max(LIMITS.maxEntries)
    .optional()
    .describe(`Maximum emitted rows: directories, files and symbols (default ${LIMITS.defaultEntries}).`),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Output character budget for the tree format (default ${LIMITS.defaultOutlineChars}).`),
  include: z
    .array(z.string().max(256))
    .max(32)
    .optional()
    .describe('Glob patterns (relative to the start path) that files must match.'),
  exclude: z
    .array(z.string().max(256))
    .max(64)
    .optional()
    .describe('Additional glob patterns to exclude. Built-in excludes such as node_modules always apply.'),
  include_hidden: z
    .boolean()
    .optional()
    .describe('Include hidden files and directories (names beginning with a dot). Default false.'),
  languages: z
    .array(z.enum(LANGUAGE_VALUES))
    .max(LANGUAGE_VALUES.length)
    .optional()
    .describe('Restrict output to these languages.'),
  kinds: z
    .array(symbolKindSchema)
    .max(ALL_SYMBOL_KINDS.length)
    .optional()
    .describe('Keep only these symbol kinds. Container symbols stay when a selected descendant is kept.'),
  docs: z
    .boolean()
    .optional()
    .describe('Include the first sentence of attached documentation (default true).'),
  symbols: z
    .boolean()
    .optional()
    .describe('Emit symbol rows. Set false for a file-only structure (default true).'),
  references: z
    .boolean()
    .optional()
    .describe('Include the resolved reference list when the path is a single file (default true).'),
  format: z
    .enum(['tree', 'json'])
    .optional()
    .describe('Output format. "tree" is compact text; "json" is structured and machine-readable.'),
};

export type OutlineArgs = z.infer<z.ZodObject<typeof outlineInputSchema>>;

export async function runOutline(context: ToolContext, args: OutlineArgs) {
  const started = Date.now();
  const deadline = started + LIMITS.timeBudgetMs;
  const resolved = resolveRequestedPath(args.path ?? '.', context.roots, 'any');

  let walkStats: ScanResult['stats'];
  let scanRoot: DirNode;

  if (resolved.kind === 'file') {
    const language = languageForFile(resolved.real);
    if (language === undefined) {
      throw new ToolError(
        'UNSUPPORTED_LANGUAGE',
        `Not a supported source file: ${resolved.display}. Supported extensions: ${supportedExtensions().join(', ')}`,
      );
    }
    if (args.languages !== undefined && !args.languages.includes(language)) {
      throw new ToolError('UNSUPPORTED_LANGUAGE', `File language (${language}) is excluded by the languages filter.`);
    }
    const stat = fs.statSync(resolved.real);
    const file: FileNode = {
      name: path.basename(resolved.real),
      rel: path.basename(resolved.real),
      abs: resolved.real,
      language,
      bytes: stat.size,
    };
    walkStats = {
      directories: 1,
      files: 1,
      symlinksSkipped: 0,
      nonCodeSkipped: 0,
      errors: 0,
      hitFileLimit: false,
      hitDirLimit: false,
      deadlineHit: false,
    };
    const parent = path.dirname(resolved.real);
    scanRoot = {
      name: path.basename(parent),
      rel: '.',
      abs: parent,
      dirs: [],
      files: [file],
    };
  } else {
    const scanOptions: ScanOptions = {
      root: resolved.real,
      maxDepth: args.depth ?? LIMITS.defaultDepth,
      includeHidden: args.include_hidden ?? false,
      excludeNames: DEFAULT_EXCLUDES,
      include: args.include ?? [],
      exclude: args.exclude ?? [],
      maxFiles: LIMITS.maxScanFiles,
      maxDirs: LIMITS.maxScanDirs,
      deadline,
      ...(args.languages === undefined ? {} : { languages: new Set<LanguageId>(args.languages) }),
    };
    const scan = scanDirectory(scanOptions);
    walkStats = scan.stats;
    scanRoot = scan.root;
  }

  const collected = await collectOutlines(
    scanRoot,
    {
      maxEntries: args.max_entries ?? LIMITS.defaultEntries,
      docs: args.docs ?? true,
      ...(args.kinds === undefined ? {} : { kinds: new Set<SymbolKind>(args.kinds) }),
      symbols: args.symbols ?? true,
      deadline,
    },
    (file) => context.service.outline(file.abs, file.language),
  );

  const elapsedMs = Date.now() - started;
  const displayRoot = resolved.kind === 'file' ? displayPath(path.dirname(resolved.real), resolved.root) : resolved.display;

  let references: Reference[] | undefined;
  let referencesTruncated = false;
  if (resolved.kind === 'file' && args.references !== false) {
    const collectedFile = collected.root.files[0];
    referencesTruncated = collectedFile?.outline.referencesTruncated === true;
    const baseReferences = collectedFile?.outline.references.filter((reference) => reference.kind !== 'call') ?? [];
    if (collectedFile !== undefined && baseReferences.length > 0) {
      const index = ProjectIndex.build(resolved.root);
      references = resolveFileReferences(
        baseReferences,
        resolved.real,
        collectedFile.outline.language,
        resolved.root,
        index,
        collectDeclaredNames(collectedFile.outline.symbols),
      );
    }
  }

  if (args.format === 'json') {
    const referencesByFile =
      references === undefined ? undefined : new Map<string, readonly Reference[]>([[resolved.real, references]]);
    return textResult(
      renderJson(collected.root, collected.stats, {
        displayRoot,
        walkStats,
        elapsedMs,
        ...(referencesByFile === undefined ? {} : { referencesByFile }),
      }),
    );
  }

  const rendered = renderTree(collected.root, collected.stats, {
    displayRoot,
    maxChars: args.max_chars ?? Math.min(context.outputBudget, LIMITS.defaultOutlineChars),
    docs: args.docs ?? true,
    walkStats,
    elapsedMs,
    ...(references === undefined ? {} : { references }),
    ...(referencesTruncated ? { referencesTruncated: true } : {}),
  });
  return textResult(rendered.text);
}

/** Names declared in the file, used to resolve self-references. */
function collectDeclaredNames(symbols: readonly SymbolNode[]): Set<string> {
  const names = new Set<string>();
  const memberKinds = new Set(['method', 'constructor', 'getter', 'setter', 'property', 'field']);
  const visit = (nodes: readonly SymbolNode[]): void => {
    for (const node of nodes) {
      if (!memberKinds.has(node.kind) && node.synthetic !== true) {
        names.add(node.name);
      }
      if (node.children !== undefined) {
        visit(node.children);
      }
    }
  };
  visit(symbols);
  return names;
}
