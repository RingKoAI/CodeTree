/**
 * `grep` tool: line-oriented text search with grep-style output.
 *
 * Unlike `search` (which is symbol-first), grep walks every readable text file,
 * prints `path:line: text`, and supports the grep flags an agent expects:
 * literal or regex matching, case sensitivity, whole words, context lines,
 * per-file counts and files-with-matches.
 */

import { LIMITS } from '../../config.js';
import type { LanguageId } from '../../model/outline.js';
import { readSourceFile } from '../../util/fs.js';
import { displayPath, resolveRequestedPath } from '../../util/paths.js';
import { escapeForDisplay, truncate } from '../../util/text.js';
import type { ToolContext } from '../context.js';
import { textResult } from '../result.js';
import { buildMatcher } from './matcher.js';
import type { GrepArgs } from './schema.js';
import { walkTextFiles, type TextFile, type WalkStats } from './walker.js';

export { grepInputSchema, type GrepArgs } from './schema.js';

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
    walkTextFiles(resolved.real, resolved.real, 0, {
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
