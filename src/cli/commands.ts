/**
 * One-shot CLI commands: print an outline or run grep.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { toToolError } from '../errors.js';
import { fatal } from '../log.js';
import type { ToolContext } from '../tools/context.js';
import { runGrep, type GrepArgs } from '../tools/grep/index.js';
import { runOutline, type OutlineArgs } from '../tools/outline.js';
import { resolveRequestedPath } from '../util/paths.js';
import type { GrepCliOptions, PrintOptions } from './options.js';

export async function printOnce(context: ToolContext, print: PrintOptions): Promise<void> {
  try {
    const resolved = resolveRequestedPath(print.target, context.roots, 'any');
    const args = {
      path: resolved.display,
      format: print.format,
      references: print.references,
      ...(print.depth === undefined ? {} : { depth: print.depth }),
    } as OutlineArgs;
    writeToolResult(await runOutline(context, args));
  } catch (error) {
    fatal(toToolError(error).message);
    process.exitCode = 1;
  }
}

export async function grepOnce(context: ToolContext, grep: GrepCliOptions): Promise<void> {
  try {
    const args: GrepArgs = {
      pattern: grep.pattern,
      regex: grep.regex,
      case_sensitive: grep.caseSensitive,
      word: grep.word,
      context: grep.context,
      max_count: grep.maxCount,
      files_with_matches: grep.filesWithMatches,
      count: grep.count,
      include: grep.include,
      exclude: grep.exclude,
      include_hidden: grep.includeHidden,
      ...(grep.path === undefined ? {} : { path: grep.path }),
      ...(grep.maxChars === undefined ? {} : { max_chars: grep.maxChars }),
    };
    writeToolResult(await runGrep(context, args));
  } catch (error) {
    fatal(toToolError(error).message);
    process.exitCode = 1;
  }
}

function writeToolResult(result: CallToolResult): void {
  const block = result.content[0];
  const text = block !== undefined && block.type === 'text' ? block.text : '';
  if (result.isError === true) {
    process.stderr.write(`${text}\n`);
    process.exitCode = 1;
    return;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
}
