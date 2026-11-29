/**
 * Bounded text-file walker for grep.
 *
 * Unlike the code scanner, this includes every readable text file (READMEs,
 * configs, headers) and only filters by language when the caller asks for it.
 */

import fs from 'node:fs';
import path from 'node:path';

import { minimatch } from 'minimatch';

import { DEFAULT_EXCLUDES, LIMITS } from '../../config.js';
import type { LanguageId } from '../../model/outline.js';
import { languageForFile } from '../../parse/registry.js';
import { displayPath } from '../../util/paths.js';

export interface TextFile {
  abs: string;
  rel: string;
  bytes: number;
}

export interface WalkStats {
  files: number;
  directories: number;
  symlinksSkipped: number;
  limitReached: boolean;
  deadlineReached: boolean;
}

export interface WalkOptions {
  deadline: number;
  includeHidden: boolean;
  include: readonly string[];
  exclude: readonly string[];
  languages: ReadonlySet<LanguageId> | undefined;
  files: TextFile[];
  stats: WalkStats;
}

const DEFAULT_EXCLUDED_NAMES = new Set(DEFAULT_EXCLUDES);

export function walkTextFiles(absolute: string, root: string, depth: number, options: WalkOptions): void {
  if (options.stats.limitReached || options.stats.deadlineReached || depth > LIMITS.maxDepth) {
    return;
  }
  if (Date.now() > options.deadline) {
    options.stats.deadlineReached = true;
    return;
  }
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(absolute, { withFileTypes: true });
  } catch {
    return;
  }
  options.stats.directories += 1;
  entries.sort((left, right) => {
    const leftDir = left.isDirectory() ? 0 : 1;
    const rightDir = right.isDirectory() ? 0 : 1;
    if (leftDir !== rightDir) {
      return leftDir - rightDir;
    }
    return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
  });

  for (const entry of entries) {
    if (options.stats.limitReached || options.stats.deadlineReached) {
      return;
    }
    if (entry.isSymbolicLink()) {
      options.stats.symlinksSkipped += 1;
      continue;
    }
    if (!options.includeHidden && entry.name.startsWith('.')) {
      continue;
    }
    const childAbs = path.join(absolute, entry.name);
    const rel = displayPath(childAbs, root);

    if (entry.isDirectory()) {
      if (DEFAULT_EXCLUDED_NAMES.has(entry.name) || matchesAny(rel, options.exclude)) {
        continue;
      }
      if (options.stats.directories >= LIMITS.maxScanDirs) {
        options.stats.limitReached = true;
        return;
      }
      walkTextFiles(childAbs, root, depth + 1, options);
      continue;
    }
    if (!entry.isFile()) {
      continue;
    }
    if (matchesAny(rel, options.exclude)) {
      continue;
    }
    if (options.include.length > 0 && !matchesAny(rel, options.include)) {
      continue;
    }
    if (options.languages !== undefined) {
      const language = languageForFile(childAbs);
      if (language === undefined || !options.languages.has(language)) {
        continue;
      }
    }
    if (options.stats.files >= LIMITS.maxScanFiles) {
      options.stats.limitReached = true;
      return;
    }
    let bytes = 0;
    try {
      bytes = fs.statSync(childAbs).size;
    } catch {
      continue;
    }
    options.files.push({ abs: childAbs, rel, bytes });
    options.stats.files += 1;
  }
}

function matchesAny(relativePath: string, patterns: readonly string[]): boolean {
  for (const pattern of patterns) {
    if (minimatch(relativePath, pattern, { dot: true })) {
      return true;
    }
  }
  return false;
}
