/**
 * Bounded, read-only directory traversal.
 *
 * The walker only descends while every configured bound allows it, never
 * follows symlinks or junctions, and records why a branch stopped instead of
 * pretending the branch was complete.
 */

import fs from 'node:fs';
import path from 'node:path';

import { minimatch } from 'minimatch';

import type { LanguageId } from '../model/outline.js';
import { languageForFile } from '../parse/registry.js';

export interface FileNode {
  name: string;
  /** Path relative to the scan root, forward slashes. */
  rel: string;
  /** Canonical absolute path. */
  abs: string;
  language: LanguageId;
  bytes: number;
}

export type TruncationReason = 'depth' | 'limit' | 'deadline' | 'error';

export interface DirNode {
  name: string;
  rel: string;
  abs: string;
  dirs: DirNode[];
  files: FileNode[];
  truncated?: TruncationReason;
  error?: string;
}

export interface ScanStats {
  directories: number;
  files: number;
  symlinksSkipped: number;
  nonCodeSkipped: number;
  errors: number;
  hitFileLimit: boolean;
  hitDirLimit: boolean;
  deadlineHit: boolean;
}

export interface ScanResult {
  root: DirNode;
  stats: ScanStats;
}

export interface ScanOptions {
  root: string;
  maxDepth: number;
  includeHidden: boolean;
  excludeNames: readonly string[];
  include: readonly string[];
  exclude: readonly string[];
  /** Restrict traversal to these languages; every language when omitted. */
  languages?: ReadonlySet<LanguageId> | undefined;
  maxFiles: number;
  maxDirs: number;
  /** Epoch milliseconds after which traversal stops. */
  deadline: number;
}

interface ScanState {
  options: ScanOptions;
  stats: ScanStats;
  excludedNames: ReadonlySet<string>;
  stopped: boolean;
}

/** Walk `options.root` and return a nested directory model. */
export function scanDirectory(options: ScanOptions): ScanResult {
  const state: ScanState = {
    options,
    stats: {
      directories: 0,
      files: 0,
      symlinksSkipped: 0,
      nonCodeSkipped: 0,
      errors: 0,
      hitFileLimit: false,
      hitDirLimit: false,
      deadlineHit: false,
    },
    excludedNames: new Set(options.excludeNames),
    stopped: false,
  };
  const rootNode = scanNode(options.root, '.', 0, state);
  return { root: rootNode, stats: state.stats };
}

function scanNode(abs: string, rel: string, depth: number, state: ScanState): DirNode {
  const node: DirNode = {
    name: depth === 0 ? path.basename(abs) : rel.slice(rel.lastIndexOf('/') + 1),
    rel,
    abs,
    dirs: [],
    files: [],
  };

  if (state.stopped || depth > state.options.maxDepth) {
    node.truncated = state.stats.deadlineHit ? 'deadline' : 'depth';
    return node;
  }
  if (Date.now() > state.options.deadline) {
    state.stopped = true;
    state.stats.deadlineHit = true;
    node.truncated = 'deadline';
    return node;
  }

  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    state.stats.errors += 1;
    node.truncated = 'error';
    node.error = 'directory is not readable';
    return node;
  }

  state.stats.directories += 1;

  entries.sort((left, right) => {
    const leftDir = left.isDirectory() ? 0 : 1;
    const rightDir = right.isDirectory() ? 0 : 1;
    if (leftDir !== rightDir) {
      return leftDir - rightDir;
    }
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });

  for (const entry of entries) {
    if (state.stopped) {
      node.truncated = state.stats.deadlineHit ? 'deadline' : 'limit';
      break;
    }
    if (Date.now() > state.options.deadline) {
      state.stopped = true;
      state.stats.deadlineHit = true;
      node.truncated = 'deadline';
      break;
    }
    if (entry.isSymbolicLink()) {
      state.stats.symlinksSkipped += 1;
      continue;
    }
    const childAbs = path.join(abs, entry.name);
    const childRel = rel === '.' ? entry.name : `${rel}/${entry.name}`;

    if (entry.isDirectory()) {
      if (!state.options.includeHidden && entry.name.startsWith('.')) {
        continue;
      }
      if (state.excludedNames.has(entry.name) || matchesAny(childRel, state.options.exclude)) {
        continue;
      }
      if (state.stats.directories >= state.options.maxDirs) {
        state.stats.hitDirLimit = true;
        state.stopped = true;
        node.truncated = 'limit';
        break;
      }
      const child = scanNode(childAbs, childRel, depth + 1, state);
      node.dirs.push(child);
      continue;
    }

    if (!entry.isFile()) {
      continue;
    }
    if (!state.options.includeHidden && entry.name.startsWith('.')) {
      continue;
    }
    if (matchesAny(childRel, state.options.exclude)) {
      continue;
    }
    if (state.options.include.length > 0 && !matchesAny(childRel, state.options.include)) {
      continue;
    }
    const language = languageForFile(entry.name);
    if (language === undefined) {
      state.stats.nonCodeSkipped += 1;
      continue;
    }
    if (state.options.languages !== undefined && !state.options.languages.has(language)) {
      continue;
    }
    if (state.stats.files >= state.options.maxFiles) {
      state.stats.hitFileLimit = true;
      state.stopped = true;
      node.truncated = 'limit';
      break;
    }
    let bytes = 0;
    try {
      bytes = fs.statSync(childAbs).size;
    } catch {
      state.stats.errors += 1;
      continue;
    }
    node.files.push({ name: entry.name, rel: childRel, abs: childAbs, language, bytes });
    state.stats.files += 1;
  }

  return node;
}

function matchesAny(relPath: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    if (minimatch(relPath, pattern, { dot: true })) {
      return true;
    }
  }
  return false;
}
