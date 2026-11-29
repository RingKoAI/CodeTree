/**
 * `grep` tool: line-oriented text search with grep-style output.
 *
 * Unlike `search` (which is symbol-first), grep walks every readable text file,
 * prints `path:line: text`, and supports the grep flags an agent expects:
 * literal or regex matching, case sensitivity, whole words, context lines,
 * per-file counts and files-with-matches.
 */

import fs from 'node:fs';
import path from 'node:path';

import { minimatch } from 'minimatch';
import { z } from 'zod';

import { DEFAULT_EXCLUDES, LIMITS } from '../config.js';
import { ToolError } from '../errors.js';
import type { LanguageId } from '../model/outline.js';
import { languageForFile } from '../parse/registry.js';
import { readSourceFile } from '../util/fs.js';
import { displayPath, resolveRequestedPath } from '../util/paths.js';
import { escapeForDisplay, truncate } from '../util/text.js';
import type { ToolContext } from './context.js';
import { textResult } from './result.js';

const LANGUAGE_VALUES = ['typescript', 'tsx', 'javascript', 'python', 'java', 'kotlin'] as const;

export const grepInputSchema = {
  pattern: z.string().min(1).max(512).describe('Text or regular expression to look for.'),
  path: z
    .string()
    .max(4_096)
    .optional()
    .describe('File or directory to search, relative to a configured root. Defaults to the root.'),
  regex: z
    .boolean()
    .optional()
    .describe('Treat pattern as an ECMAScript regular expression (default true). Set false for a literal string.'),
  case_sensitive: z.boolean().optional().describe('Match case-sensitively. Default true, like grep.'),
  word: z.boolean().optional().describe('Match whole words only.'),
  context: z
    .number()
    .int()
    .min(0)
    .max(LIMITS.maxContextLines)
    .optional()
    .describe(`Lines of context before and after each match (default 0, max ${LIMITS.maxContextLines}).`),
  max_count: z
    .number()
    .int()
    .min(1)
    .max(LIMITS.maxGrepMatches)
    .optional()
    .describe(`Stop after this many matching lines (default ${LIMITS.defaultGrepMatches}).`),
  files_with_matches: z
    .boolean()
    .optional()
    .describe('Print only the names of files containing a match, one per line.'),
  count: z.boolean().optional().describe('Print the number of matching lines per file.'),
  include: z.array(z.string().max(256)).max(32).optional().describe('Glob patterns files must match.'),
  exclude: z.array(z.string().max(256)).max(64).optional().describe('Glob patterns to exclude.'),
  include_hidden: z.boolean().optional().describe('Include hidden files and directories. Default false.'),
  languages: z
    .array(z.enum(LANGUAGE_VALUES))
    .max(LANGUAGE_VALUES.length)
    .optional()
    .describe('Restrict the search to these source languages.'),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Character budget for the result (default ${LIMITS.defaultSearchChars}).`),
};

export type GrepArgs = z.infer<z.ZodObject<typeof grepInputSchema>>;

interface TextFile {
  abs: string;
  rel: string;
  bytes: number;
}

interface WalkStats {
  files: number;
  directories: number;
  symlinksSkipped: number;
  limitReached: boolean;
  deadlineReached: boolean;
}

const DEFAULT_EXCLUDED_NAMES = new Set(DEFAULT_EXCLUDES);

export async function runGrep(context: ToolContext, args: GrepArgs) {
  const started = Date.now();
  const deadline = started + LIMITS.timeBudgetMs;
  const resolved = resolveRequestedPath(args.path ?? '.', context.roots, 'any');
  const matcher = buildMatcher(args);
  const languages = args.languages === undefined ? undefined : new Set<LanguageId>(args.languages);

  const files: TextFile[] = [];
  const stats: WalkStats = {
    files: 0,
    directories: 0,
    symlinksSkipped: 0,
    limitReached: false,
    deadlineReached: false,
  };

  if (resolved.kind === 'file') {
    stats.files = 1;
    stats.directories = 1;
    files.push({ abs: resolved.real, rel: resolved.display, bytes: 0 });
  } else {
    walk(resolved.real, resolved.real, 0, {
      deadline,
      includeHidden: args.include_hidden ?? false,
      include: args.include ?? [],
      exclude: args.exclude ?? [],
      languages,
      files,
      stats,
    });
  }

  const maxMatches = args.max_count ?? LIMITS.defaultGrepMatches;
  const budget = Math.min(
    args.max_chars ?? context.outputBudget,
    LIMITS.defaultSearchChars,
    LIMITS.maxChars,
  );

  const lines: string[] = [];
  let used = 0;
  let truncated = false;
  const pushLine = (line: string): boolean => {
    if (used + line.length + 1 > budget) {
      truncated = true;
      return false;
    }
    lines.push(line);
    used += line.length + 1;
    return true;
  };

  let matches = 0;
  let matchedFiles = 0;
  let skipped = 0;
  let stopped = false;

  for (const file of files) {
    if (stopped || Date.now() > deadline) {
      stats.deadlineReached = stats.deadlineReached || Date.now() > deadline;
      break;
    }
    let source;
    try {
      source = readSourceFile(file.abs, context.maxFileBytes);
    } catch {
      skipped += 1;
      continue;
    }
    const fileLines = source.text.split(/\r?\n/u);
    const filePath = displayPath(file.abs, resolved.root);
    const hits: number[] = [];
    for (let index = 0; index < fileLines.length; index += 1) {
      const text = fileLines[index] ?? '';
      if (matcher(text)) {
        hits.push(index);
      }
    }
    if (hits.length === 0) {
      continue;
    }
    matchedFiles += 1;

    if (args.files_with_matches === true) {
      if (!pushLine(filePath)) {
        stopped = true;
        break;
      }
      continue;
    }
    if (args.count === true) {
      if (!pushLine(`${filePath}:${hits.length}`)) {
        stopped = true;
        break;
      }
      matches += hits.length;
      if (matches >= maxMatches) {
        stopped = true;
        break;
      }
      continue;
    }

    const contextLines = args.context ?? 0;
    let printedThrough = -1;
    for (const hit of hits) {
      if (matches >= maxMatches) {
        stopped = true;
        break;
      }
      const start = Math.max(0, hit - contextLines);
      const end = Math.min(fileLines.length - 1, hit + contextLines);
      if (printedThrough >= 0 && start > printedThrough + 1 && !pushLine('--')) {
        stopped = true;
        break;
      }
      for (let index = Math.max(start, printedThrough + 1); index <= end; index += 1) {
        const text = truncate(escapeForDisplay((fileLines[index] ?? '').replace(/\t/gu, '    ')), 400);
        const separator = index === hit ? ':' : '-';
        if (!pushLine(`${filePath}${separator}${index + 1}${separator} ${text}`)) {
          stopped = true;
          break;
        }
        printedThrough = index;
      }
      matches += 1;
      if (stopped) {
        break;
      }
    }
    if (stopped) {
      break;
    }
  }

  if (matches >= maxMatches && !stopped) {
    stopped = true;
  }
  if (truncated || stopped) {
    lines.push(
      `... (${stopped ? `stopped at ${matches} match(es)` : 'output budget reached'}; narrow the path or raise max_chars)`,
    );
  }
  if (matchedFiles === 0) {
    lines.push('(no matches)');
  }
  const listOnly = args.files_with_matches === true;
  const summary: string[] = [];
  if (listOnly) {
    summary.push(`${matchedFiles} file${matchedFiles === 1 ? '' : 's'} with matches`);
  } else {
    summary.push(`${matches} match${matches === 1 ? '' : 'es'}`);
    summary.push(`${matchedFiles} file${matchedFiles === 1 ? '' : 's'} matched`);
  }
  summary.push(`${stats.files} file${stats.files === 1 ? '' : 's'} scanned`);
  if (skipped > 0) {
    summary.push(`${skipped} skipped`);
  }
  summary.push(`${Date.now() - started} ms`);
  lines.push('', `[${summary.join(' · ')}]`);

  return textResult(lines.join('\n'));
}

interface WalkOptions {
  deadline: number;
  includeHidden: boolean;
  include: readonly string[];
  exclude: readonly string[];
  languages: ReadonlySet<LanguageId> | undefined;
  files: TextFile[];
  stats: WalkStats;
}

function walk(absolute: string, root: string, depth: number, options: WalkOptions): void {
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
      walk(childAbs, root, depth + 1, options);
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

/** Compile one matcher; invalid expressions become actionable errors. */
function buildMatcher(args: GrepArgs): (text: string) => boolean {
  const caseSensitive = args.case_sensitive ?? true;
  const regex = args.regex ?? true;
  let source = regex ? args.pattern : escapeRegExp(args.pattern);
  if (args.word === true) {
    source = `\\b(?:${source})\\b`;
  }
  let expression: RegExp;
  try {
    expression = new RegExp(source, caseSensitive ? 'u' : 'iu');
  } catch (error) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      `Invalid regular expression: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  return (text: string) => expression.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
