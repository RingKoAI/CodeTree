/**
 * Budgeted collection of file outlines for rendering.
 *
 * Both renderers consume this structure, so entry accounting, kind filtering
 * and deadline handling stay in one place.
 */

import type { FileOutline, LanguageId, SymbolKind, SymbolNode } from '../model/outline.js';
import type { DirNode, FileNode } from '../scan/walker.js';

export interface CollectOptions {
  /** Maximum emitted rows: directories, files and symbols. */
  maxEntries: number;
  /** Include documentation summaries on symbols. */
  docs: boolean;
  /** Keep only these symbol kinds; containers with selected descendants stay. */
  kinds?: ReadonlySet<SymbolKind> | undefined;
  /** Emit symbol rows at all. */
  symbols: boolean;
  /** Optional cheap file filter applied before parsing. */
  includeFile?: ((file: FileNode) => boolean) | undefined;
  /** Epoch milliseconds after which collection stops. */
  deadline: number;
}

export interface CollectedFile {
  file: FileNode;
  outline: FileOutline;
  symbols: SymbolNode[];
}

export interface CollectedDir {
  dir: DirNode;
  dirs: CollectedDir[];
  files: CollectedFile[];
  truncated: boolean;
}

export interface CollectStats {
  files: number;
  directories: number;
  symbols: number;
  parseFailures: number;
  syntaxErrors: number;
  languages: LanguageId[];
  truncated: ('max_entries' | 'deadline')[];
}

export interface CollectResult {
  root: CollectedDir;
  stats: CollectStats;
}

export type OutlineProvider = (file: FileNode) => Promise<FileOutline>;

interface CollectState {
  options: CollectOptions;
  outlineFor: OutlineProvider;
  emitted: number;
  stopReason: 'max_entries' | 'deadline' | undefined;
  stats: CollectStats;
  languages: Set<LanguageId>;
}

/** Collect outlines depth-first, stopping cleanly when a budget is reached. */
export async function collectOutlines(
  root: DirNode,
  options: CollectOptions,
  outlineFor: OutlineProvider,
): Promise<CollectResult> {
  const state: CollectState = {
    options,
    outlineFor,
    emitted: 0,
    stopReason: undefined,
    stats: {
      files: 0,
      directories: 0,
      symbols: 0,
      parseFailures: 0,
      syntaxErrors: 0,
      languages: [],
      truncated: [],
    },
    languages: new Set<LanguageId>(),
  };

  const collected = await collectDir(root, state, 0);
  state.stats.languages = [...state.languages].sort();
  if (state.stopReason !== undefined) {
    state.stats.truncated.push(state.stopReason);
  }
  return { root: collected, stats: state.stats };
}

async function collectDir(node: DirNode, state: CollectState, depth: number): Promise<CollectedDir> {
  const collected: CollectedDir = {
    dir: node,
    dirs: [],
    files: [],
    truncated: false,
  };

  if (depth > 0) {
    if (!reserve(state, 1)) {
      collected.truncated = true;
      return collected;
    }
    state.stats.directories += 1;
  }

  for (const child of node.dirs) {
    if (state.stopReason !== undefined) {
      collected.truncated = true;
      break;
    }
    const childCollected = await collectDir(child, state, depth + 1);
    collected.dirs.push(childCollected);
    if (childCollected.truncated) {
      collected.truncated = true;
    }
  }

  for (const file of node.files) {
    if (state.stopReason !== undefined) {
      collected.truncated = true;
      break;
    }
    if (state.options.includeFile !== undefined && !state.options.includeFile(file)) {
      continue;
    }
    if (Date.now() > state.options.deadline) {
      state.stopReason = 'deadline';
      collected.truncated = true;
      break;
    }
    if (!reserve(state, 1)) {
      collected.truncated = true;
      break;
    }
    const outline = await state.outlineFor(file);
    state.stats.files += 1;
    state.languages.add(file.language);
    if (outline.error !== undefined) {
      state.stats.parseFailures += 1;
    }
    state.stats.syntaxErrors += outline.syntaxErrors;
    const symbols = state.options.symbols ? filterSymbols(outline.symbols, state.options.kinds) : [];
    const kept: SymbolNode[] = [];
    for (const symbol of symbols) {
      const accounted = accountSymbol(symbol, state);
      if (accounted === undefined) {
        collected.truncated = true;
        break;
      }
      kept.push(accounted);
    }
    collected.files.push({ file, outline: trimOutline(outline), symbols: kept });
    if (state.stopReason !== undefined) {
      collected.truncated = true;
      break;
    }
  }

  return collected;
}

/** Count a symbol row and its descendants against the entry budget. */
function accountSymbol(symbol: SymbolNode, state: CollectState): SymbolNode | undefined {
  if (state.stopReason !== undefined) {
    return undefined;
  }
  if (!reserve(state, 1)) {
    return undefined;
  }
  state.stats.symbols += 1;
  const retained: SymbolNode = state.options.docs ? symbol : withoutDoc(symbol);
  if (symbol.children === undefined || symbol.children.length === 0) {
    return retained;
  }
  const children: SymbolNode[] = [];
  for (const child of symbol.children) {
    const accounted = accountSymbol(child, state);
    if (accounted === undefined) {
      break;
    }
    children.push(accounted);
  }
  return { ...retained, children };
}

function withoutDoc(symbol: SymbolNode): SymbolNode {
  if (symbol.doc === undefined) {
    return symbol;
  }
  const copy = { ...symbol };
  delete copy.doc;
  return copy;
}

/** Reserve `count` rows; records the stop reason when the budget is exhausted. */
function reserve(state: CollectState, count: number): boolean {
  if (state.emitted + count > state.options.maxEntries) {
    state.stopReason ??= 'max_entries';
    return false;
  }
  state.emitted += count;
  return true;
}

function filterSymbols(symbols: readonly SymbolNode[], kinds: ReadonlySet<SymbolKind> | undefined): SymbolNode[] {
  if (kinds === undefined) {
    return [...symbols];
  }
  const visit = (nodes: readonly SymbolNode[]): SymbolNode[] => {
    const kept: SymbolNode[] = [];
    for (const node of nodes) {
      const children = node.children === undefined ? undefined : visit(node.children);
      if (kinds.has(node.kind) || (children !== undefined && children.length > 0)) {
        kept.push(children === undefined ? node : { ...node, children });
      }
    }
    return kept;
  };
  return visit(symbols);
}

function trimOutline(outline: FileOutline): FileOutline {
  if (outline.error === undefined) {
    return outline;
  }
  return { ...outline, symbols: [] };
}
