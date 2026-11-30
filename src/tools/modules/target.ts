/**
 * Load the files and outlines a module-level query needs.
 *
 * File targets parse one file; directory targets use the same bounded scanner
 * and outline collector as `outline`, so depth, include/exclude and the
 * deadline behave identically.
 */

import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_EXCLUDES, LIMITS } from '../../config.js';
import { ToolError } from '../../errors.js';
import type { FileOutline, LanguageId } from '../../model/outline.js';
import { languageForFile } from '../../parse/registry.js';
import { collectOutlines } from '../../render/collect.js';
import { scanDirectory, type FileNode } from '../../scan/walker.js';
import { displayPath, resolveRequestedPath } from '../../util/paths.js';
import { readSourceFile } from '../../util/fs.js';
import type { ToolContext } from '../context.js';

export interface ModuleFile {
  abs: string;
  rel: string;
  language: LanguageId;
  outline: FileOutline;
}

export interface ModuleLoad {
  root: string;
  displayRoot: string;
  files: ModuleFile[];
  scannedFiles: number;
  scannedDirectories: number;
  truncated: boolean;
  elapsedMs: number;
}

export interface ModuleLoadOptions {
  path?: string;
  depth?: number;
  include?: string[];
  exclude?: string[];
  languages?: LanguageId[];
  symbols: boolean;
  /** Keep every reference occurrence instead of one row per name (for `usages`). */
  detailed?: boolean;
  /** Skip files whose source does not contain this literal text (for `usages`). */
  contains?: string;
}

export async function loadModules(context: ToolContext, options: ModuleLoadOptions): Promise<ModuleLoad> {
  const started = Date.now();
  const deadline = started + LIMITS.timeBudgetMs;
  const resolved = resolveRequestedPath(options.path ?? '.', context.roots, 'any');
  const selected = options.languages === undefined ? undefined : new Set<LanguageId>(options.languages);
  const contains = options.contains;

  if (resolved.kind === 'file') {
    const language = languageForFile(resolved.real);
    if (language === undefined) {
      throw new ToolError(
        'UNSUPPORTED_LANGUAGE',
        `Not a supported source file: ${resolved.display}.`,
      );
    }
    if (selected !== undefined && !selected.has(language)) {
      throw new ToolError('UNSUPPORTED_LANGUAGE', `File language (${language}) is excluded by the languages filter.`);
    }
    const stat = fs.statSync(resolved.real);
    const file: FileNode = {
      name: path.basename(resolved.real),
      rel: displayPath(resolved.real, resolved.root),
      abs: resolved.real,
      language,
      bytes: stat.size,
    };
    const outline = await context.service.outline(file.abs, language, options.detailed ?? false);
    return {
      root: resolved.root,
      displayRoot: resolved.display,
      files: [{ abs: file.abs, rel: file.rel, language, outline }],
      scannedFiles: 1,
      scannedDirectories: 1,
      truncated: false,
      elapsedMs: Date.now() - started,
    };
  }

  const scan = scanDirectory({
    root: resolved.real,
    maxDepth: options.depth ?? LIMITS.defaultDepth,
    includeHidden: false,
    excludeNames: DEFAULT_EXCLUDES,
    include: options.include ?? [],
    exclude: options.exclude ?? [],
    maxFiles: LIMITS.maxScanFiles,
    maxDirs: LIMITS.maxScanDirs,
    deadline,
  });

  const collected = await collectOutlines(
    scan.root,
    {
      maxEntries: LIMITS.maxEntries,
      docs: true,
      symbols: options.symbols,
      deadline,
      ...(contains === undefined
        ? {}
        : { includeFile: (file: FileNode) => fileContains(file.abs, contains) }),
    },
    (file) => context.service.outline(file.abs, file.language, options.detailed ?? false),
  );

  const files: ModuleFile[] = [];
  const visit = (node: typeof collected.root): void => {
    for (const file of node.files) {
      files.push({
        abs: file.file.abs,
        rel: file.file.rel,
        language: file.file.language,
        outline: file.outline,
      });
    }
    for (const dir of node.dirs) {
      visit(dir);
    }
  };
  visit(collected.root);

  return {
    root: resolved.root,
    displayRoot: resolved.display,
    files,
    scannedFiles: scan.stats.files,
    scannedDirectories: scan.stats.directories,
    truncated: collected.stats.truncated.length > 0,
    elapsedMs: Date.now() - started,
  };
}

/** Cheap literal prefilter: a missing name cannot produce a reference. */
function fileContains(abs: string, text: string): boolean {
  try {
    return readSourceFile(abs, LIMITS.maxFileBytes).text.includes(text);
  } catch {
    // Unreadable or oversized files stay in the scan so the real error is
    // reported instead of silently turning a usage into a false negative.
    return true;
  }
}
