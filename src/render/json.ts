/**
 * JSON renderer for machine consumption.
 *
 * The shape is stable: a flat file list with nested symbols, plus explicit
 * truncation and scan statistics.
 */

import type { Reference, SymbolNode } from '../model/outline.js';
import type { ScanStats } from '../scan/walker.js';
import type { CollectedDir, CollectedFile, CollectStats } from './collect.js';

export interface JsonRenderOptions {
  displayRoot: string;
  walkStats: ScanStats;
  elapsedMs: number;
  /** Resolved references keyed by absolute file path, when a tool resolved them. */
  referencesByFile?: ReadonlyMap<string, readonly Reference[]>;
}

export function renderJson(
  collected: CollectedDir,
  collectStats: CollectStats,
  options: JsonRenderOptions,
): string {
  const files: unknown[] = [];
  collectFiles(collected, files, options);

  return JSON.stringify({
    root: options.displayRoot,
    files,
    stats: {
      files: collectStats.files,
      directories: collectStats.directories,
      symbols: collectStats.symbols,
      languages: collectStats.languages,
      parseFailures: collectStats.parseFailures,
      syntaxErrors: collectStats.syntaxErrors,
      elapsedMs: options.elapsedMs,
      scanned: {
        files: options.walkStats.files,
        directories: options.walkStats.directories,
        symlinksSkipped: options.walkStats.symlinksSkipped,
        scanLimited:
          options.walkStats.hitFileLimit || options.walkStats.hitDirLimit || options.walkStats.deadlineHit,
      },
    },
    truncated: collectStats.truncated,
  });
}

function collectFiles(node: CollectedDir, out: unknown[], options: JsonRenderOptions): void {
  for (const file of node.files) {
    out.push(fileJson(file, options));
  }
  for (const dir of node.dirs) {
    collectFiles(dir, out, options);
  }
}

function fileJson(file: CollectedFile, options: JsonRenderOptions): unknown {
  const references = options.referencesByFile?.get(file.file.abs) ?? file.outline.references;
  return {
    path: file.file.rel,
    language: file.outline.language,
    lines: file.outline.lines,
    bytes: file.outline.bytes,
    ...(file.outline.error === undefined ? {} : { error: file.outline.error }),
    symbols: file.symbols.map(symbolJson),
    references: references.filter((reference) => reference.kind !== 'call'),
  };
}

function symbolJson(symbol: SymbolNode): unknown {
  return {
    kind: symbol.kind,
    name: symbol.name,
    signature: symbol.signature,
    startLine: symbol.startLine,
    endLine: symbol.endLine,
    ...(symbol.exported === undefined ? {} : { exported: symbol.exported }),
    ...(symbol.visibility === undefined ? {} : { visibility: symbol.visibility }),
    ...(symbol.doc === undefined ? {} : { doc: symbol.doc }),
    ...(symbol.children === undefined || symbol.children.length === 0
      ? {}
      : { children: symbol.children.map(symbolJson) }),
  };
}
