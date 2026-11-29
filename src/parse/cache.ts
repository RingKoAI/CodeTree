/**
 * Bounded, mtime-validated outline cache.
 *
 * A long-lived MCP server must not grow without limit: entries are evicted in
 * least-recently-used order once either the byte budget or the entry budget is
 * exceeded. Only plain data is cached; tree-sitter trees are deleted right
 * after extraction.
 */

import { LIMITS } from '../config.js';
import type { FileOutline, FileStatFingerprint, SymbolNode } from '../model/outline.js';

interface CacheEntry {
  outline: FileOutline;
  fingerprint: FileStatFingerprint;
  cost: number;
}

/** Rough retained size of an outline, dominated by its strings. */
export function estimateOutlineCost(outline: FileOutline): number {
  let cost = 320;
  const visit = (symbols: readonly SymbolNode[]): void => {
    for (const symbol of symbols) {
      cost += 240 + symbol.name.length * 2 + symbol.signature.length * 2;
      if (symbol.doc !== undefined) {
        cost += symbol.doc.length * 2;
      }
      if (symbol.children !== undefined) {
        visit(symbol.children);
      }
    }
  };
  visit(outline.symbols);
  for (const reference of outline.references) {
    cost += 160 + reference.name.length * 2 + (reference.source?.length ?? 0) * 2 + (reference.path?.length ?? 0) * 2;
  }
  return cost;
}

export class OutlineCache {
  private readonly entries = new Map<string, CacheEntry>();
  private totalCost = 0;
  private readonly maxBytes: number;
  private readonly maxFiles: number;

  constructor(maxBytes: number = LIMITS.maxCacheBytes, maxFiles: number = LIMITS.maxCacheFiles) {
    this.maxBytes = maxBytes;
    this.maxFiles = maxFiles;
  }

  get count(): number {
    return this.entries.size;
  }

  get bytes(): number {
    return this.totalCost;
  }

  get(filePath: string, fingerprint: FileStatFingerprint): FileOutline | undefined {
    const entry = this.entries.get(filePath);
    if (entry === undefined) {
      return undefined;
    }
    if (entry.fingerprint.mtimeMs !== fingerprint.mtimeMs || entry.fingerprint.size !== fingerprint.size) {
      this.remove(filePath);
      return undefined;
    }
    // Refresh recency by reinserting at the tail of the Map.
    this.entries.delete(filePath);
    this.entries.set(filePath, entry);
    return entry.outline;
  }

  set(outline: FileOutline, fingerprint: FileStatFingerprint): void {
    const cost = estimateOutlineCost(outline);
    if (cost > this.maxBytes) {
      return;
    }
    this.remove(outline.path);
    this.entries.set(outline.path, { outline, fingerprint, cost });
    this.totalCost += cost;
    this.evict();
  }

  clear(): void {
    this.entries.clear();
    this.totalCost = 0;
  }

  private remove(filePath: string): void {
    const entry = this.entries.get(filePath);
    if (entry === undefined) {
      return;
    }
    this.entries.delete(filePath);
    this.totalCost -= entry.cost;
    if (this.totalCost < 0) {
      this.totalCost = 0;
    }
  }

  private evict(): void {
    while ((this.totalCost > this.maxBytes || this.entries.size > this.maxFiles) && this.entries.size > 0) {
      const oldest = this.entries.keys().next();
      if (oldest.done === true) {
        break;
      }
      this.remove(oldest.value);
    }
  }
}
