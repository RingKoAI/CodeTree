/**
 * `exports` tool: which declarations a file or directory exposes.
 *
 * Only top-level symbols carrying the language's exported flag are reported.
 * `export { X } from` statements have no local declaration and are reported by
 * the `imports` tool as `reexp`.
 */

import { LIMITS } from '../../config.js';
import type { SymbolKind, SymbolNode } from '../../model/outline.js';
import { escapeForDisplay, truncate } from '../../util/text.js';
import { displayPath } from '../../util/paths.js';
import type { ToolContext } from '../context.js';
import { textResult } from '../result.js';
import type { ExportsArgs } from './schema.js';
import { loadModules } from './target.js';

export async function runExports(context: ToolContext, args: ExportsArgs) {
  const loaded = await loadModules(context, {
    ...(args.path === undefined ? {} : { path: args.path }),
    ...(args.depth === undefined ? {} : { depth: args.depth }),
    ...(args.include === undefined ? {} : { include: args.include }),
    ...(args.exclude === undefined ? {} : { exclude: args.exclude }),
    ...(args.languages === undefined ? {} : { languages: args.languages }),
    symbols: true,
  });

  const kinds = args.kinds === undefined ? undefined : new Set<SymbolKind>(args.kinds);
  const groups: Array<{ rel: string; symbols: SymbolNode[] }> = [];
  let total = 0;
  for (const file of loaded.files) {
    const symbols = file.outline.symbols.filter(
      (symbol) => symbol.exported === true && (kinds === undefined || kinds.has(symbol.kind)),
    );
    if (symbols.length === 0) {
      continue;
    }
    groups.push({ rel: displayPath(file.abs, loaded.root), symbols });
    total += symbols.length;
  }

  const header = `exports  (${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} symbol${total === 1 ? '' : 's'})`;
  const lines: string[] = [header];
  const budget = Math.min(args.max_chars ?? context.outputBudget, LIMITS.defaultSearchChars, LIMITS.maxChars);
  let used = 0;
  let truncated = false;
  const push = (line: string): boolean => {
    if (used + line.length + 1 > budget) {
      truncated = true;
      return false;
    }
    lines.push(line);
    used += line.length + 1;
    return true;
  };

  for (const group of groups) {
    if (!push(group.rel)) {
      break;
    }
    for (const symbol of group.symbols) {
      const signature = truncate(escapeForDisplay(symbol.signature), 200);
      const doc = symbol.doc === undefined ? '' : `  "${truncate(escapeForDisplay(symbol.doc), 120)}"`;
      if (!push(`  :${symbol.startLine}  ${symbol.kind.padEnd(9)} ${symbol.name}  ${signature}${doc}`)) {
        break;
      }
    }
    if (truncated) {
      break;
    }
  }

  if (groups.length === 0) {
    lines.push('(no exported declarations)');
  }
  if (truncated || loaded.truncated) {
    lines.push('... (output truncated; narrow the path or raise max_chars)');
  }
  lines.push(
    '',
    `[${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} symbol${total === 1 ? '' : 's'} · ` +
      `${loaded.scannedFiles} scanned · ${loaded.elapsedMs} ms]`,
  );
  return textResult(lines.join('\n'));
}
