/**
 * `read_file` tool: numbered source lines with the file outline as a header.
 *
 * The outline answers "what is in this file"; the numbered source answers "how
 * is it implemented". Both are returned by one call so an agent does not need
 * two round trips to drill into a symbol.
 */

import { z } from 'zod';

import { LIMITS } from '../config.js';
import { ToolError } from '../errors.js';
import type { SymbolNode } from '../model/outline.js';
import { languageForFile, languageLabel } from '../parse/registry.js';
import { symbolLabel } from '../render/tree.js';
import { readSourceFile } from '../util/fs.js';
import { displayPath, resolveRequestedPath } from '../util/paths.js';
import type { ToolContext } from './context.js';
import { textResult } from './result.js';

export const readFileInputSchema = {
  path: z.string().max(4_096).describe('File to read, relative to a configured workspace root.'),
  start_line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('First line to show (1-based inclusive). Defaults to the first line.'),
  end_line: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe('Last line to show (1-based inclusive). Defaults to the last line.'),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Character budget for the whole result (default ${LIMITS.defaultFileChars}).`),
  outline: z
    .boolean()
    .optional()
    .describe('Prepend the symbol outline for supported languages. Default true.'),
};

export type ReadFileArgs = z.infer<z.ZodObject<typeof readFileInputSchema>>;

export async function runReadFile(context: ToolContext, args: ReadFileArgs) {
  const resolved = resolveRequestedPath(args.path, context.roots, 'file');
  const source = readSourceFile(resolved.real, context.maxFileBytes);
  const display = displayPath(resolved.real, resolved.root);

  const rawLines = source.text.split(/\r?\n/u);
  if (rawLines.length > 0 && rawLines[rawLines.length - 1] === '') {
    rawLines.pop();
  }
  const total = rawLines.length;
  if (total === 0) {
    return textResult(`${display}  (empty file)`);
  }

  const start = args.start_line ?? 1;
  if (start > total) {
    throw new ToolError('INVALID_ARGUMENT', `start_line ${start} is beyond the end of the file (${total} lines).`);
  }
  const end = Math.min(args.end_line ?? total, total);
  if (end < start) {
    throw new ToolError('INVALID_ARGUMENT', `end_line ${end} is before start_line ${start}.`);
  }

  const language = languageForFile(resolved.real);
  const budget = Math.min(args.max_chars ?? context.outputBudget, LIMITS.defaultFileChars, LIMITS.maxChars);
  const parts: string[] = [];
  let used = 0;
  let truncated = false;

  const append = (line: string): boolean => {
    const cost = line.length + 1;
    if (used + cost > budget) {
      truncated = true;
      return false;
    }
    parts.push(line);
    used += cost;
    return true;
  };

  const header = `# ${display}  (${language === undefined ? 'text' : languageLabel(language)} · ${total} L${language === undefined ? '' : ` · ${source.bytes} B`})`;
  append(header);

  const showOutline = (args.outline ?? true) && language !== undefined;
  let outlineError: string | undefined;
  if (showOutline) {
    try {
      const outline = await context.service.outline(resolved.real, language);
      if (outline.error !== undefined) {
        outlineError = outline.error;
      } else if (outline.symbols.length > 0) {
        append('');
        append(`symbols (${countSymbols(outline.symbols)}):`);
        renderSymbolRows(outline.symbols, 1, append);
      }
    } catch (error) {
      outlineError = error instanceof Error ? error.message : 'outline unavailable';
    }
  }

  if (outlineError !== undefined) {
    append('');
    append(`symbols unavailable: ${outlineError}`);
  }

  append('');
  append(`--- lines ${start}-${end} of ${total} ---`);

  const width = String(end).length;
  let shown = 0;
  for (let number = start; number <= end; number += 1) {
    const text = rawLines[number - 1] ?? '';
    if (!append(`${String(number).padStart(width)} | ${text}`)) {
      break;
    }
    shown += 1;
  }

  if (truncated) {
    const remaining = end - start + 1 - shown;
    parts.push(
      `... (${Math.max(remaining, 0)} more line(s) not shown; raise max_chars or narrow start_line/end_line)`,
    );
  }

  return textResult(parts.join('\n'));
}

function renderSymbolRows(symbols: readonly SymbolNode[], depth: number, append: (line: string) => boolean): void {
  const indent = '  '.repeat(depth);
  for (const symbol of symbols) {
    if (!append(`${indent}${symbolLabel(symbol, true)}`)) {
      return;
    }
    if (symbol.children !== undefined && symbol.children.length > 0) {
      renderSymbolRows(symbol.children, depth + 1, append);
    }
  }
}

function countSymbols(symbols: readonly SymbolNode[]): number {
  let total = 0;
  for (const symbol of symbols) {
    total += 1;
    if (symbol.children !== undefined) {
      total += countSymbols(symbol.children);
    }
  }
  return total;
}
