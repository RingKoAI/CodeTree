/**
 * `exports` tool: which declarations a file or directory exposes.
 *
 * Only top-level symbols carrying the language's exported flag are reported.
 * `export { X } from` statements have no local declaration and are reported by
 * the `imports` tool as `reexp`.
 */

import { LIMITS } from '../../config.js';
import type { LanguageId, Reference, SymbolKind, SymbolNode } from '../../model/outline.js';
import { ProjectIndex, resolveFileReferences } from '../../refs/project-index/index.js';
import { readSourceFile } from '../../util/fs.js';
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
    detailed: true,
  });

  const kinds = args.kinds === undefined ? undefined : new Set<SymbolKind>(args.kinds);
  const index = ProjectIndex.build(loaded.root);
  const groups: Array<{ rel: string; symbols: SymbolNode[]; reexports: ReexportRow[] }> = [];
  let total = 0;
  let totalReexports = 0;
  let referenceLimitedFiles = 0;
  for (const file of loaded.files) {
    if (file.outline.referencesTruncated === true) {
      referenceLimitedFiles += 1;
    }
    const symbols = file.outline.symbols.filter(
      (symbol) => symbol.exported === true && (kinds === undefined || kinds.has(symbol.kind)),
    );
    const reexports =
      kinds !== undefined || args.include_reexports === false
        ? []
        : collectReexports(file.outline.references, file.abs, file.language, loaded.root, index);
    if (symbols.length === 0 && reexports.length === 0) {
      continue;
    }
    groups.push({ rel: displayPath(file.abs, loaded.root), symbols, reexports });
    total += symbols.length;
    totalReexports += reexports.length;
  }

  const counts =
    `${total} symbol${total === 1 ? '' : 's'}` +
    (totalReexports > 0 ? ` · ${totalReexports} re-export${totalReexports === 1 ? '' : 's'}` : '');
  const header = `exports  (${groups.length} file${groups.length === 1 ? '' : 's'} · ${counts})`;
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
    for (const row of group.reexports) {
      const names = row.names.length === 1 ? row.names[0] : `{ ${row.names.join(', ')} }`;
      const target = row.path === undefined ? (row.external ? '  (external)' : '') : `  -> ${row.path}`;
      if (!push(`  :${row.line}  ${'via'.padEnd(9)} ${names} from "${truncate(escapeForDisplay(row.source), 120)}"${target}`)) {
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
  if (referenceLimitedFiles > 0) {
    lines.push(
      `... (reference limit reached in ${referenceLimitedFiles} file${referenceLimitedFiles === 1 ? '' : 's'}; results may be incomplete; narrow the path or use grep)`,
    );
  }
  lines.push(
    '',
    `[${groups.length} file${groups.length === 1 ? '' : 's'} · ${counts} · ` +
      `${loaded.scannedFiles} scanned · ${loaded.elapsedMs} ms]`,
  );
  return textResult(lines.join('\n'));
}

interface ReexportRow {
  line: number;
  source: string;
  names: string[];
  path?: string;
  external: boolean;
}

function collectReexports(
  references: readonly Reference[],
  fromFile: string,
  language: LanguageId,
  root: string,
  index: ProjectIndex,
): ReexportRow[] {
  if (!references.some((reference) => reference.kind === 'import' || reference.kind === 'require')) {
    return [];
  }
  const lines = readLines(fromFile);
  if (lines === undefined) {
    return [];
  }
  const resolved = resolveFileReferences(references, fromFile, language, root, index);
  const rows = new Map<string, ReexportRow>();
  for (let position = 0; position < references.length; position += 1) {
    const reference = references[position];
    const target = resolved[position];
    if (reference === undefined || target === undefined) {
      continue;
    }
    if ((reference.kind !== 'import' && reference.kind !== 'require') || reference.source === undefined) {
      continue;
    }
    if (!isReexport(lines, reference.line)) {
      continue;
    }
    const key = `${reference.line}\u0000${reference.source}`;
    const existing = rows.get(key);
    const name = reference.alias ?? reference.name;
    if (existing === undefined) {
      rows.set(key, {
        line: reference.line,
        source: reference.source,
        names: [name],
        ...(target.path === undefined ? {} : { path: target.path }),
        external: target.external === true,
      });
    } else {
      existing.names.push(name);
    }
  }
  return [...rows.values()].sort((left, right) => left.line - right.line);
}

function isReexport(lines: readonly string[], line: number): boolean {
  const start = Math.max(0, line - 6);
  for (let index = line - 1; index >= start; index -= 1) {
    const text = lines[index] ?? '';
    if (/\bexport\b[^;]*\bfrom\b/u.test(text) || /\bexport\s*\*/u.test(text)) {
      return true;
    }
    if (/\b(?:import|const|function|class|interface|type|enum)\b/u.test(text)) {
      return false;
    }
  }
  return false;
}

function readLines(abs: string): string[] | undefined {
  try {
    return readSourceFile(abs, LIMITS.maxFileBytes).text.split(/\r?\n/u);
  } catch {
    return undefined;
  }
}
