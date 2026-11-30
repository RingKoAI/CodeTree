/**
 * `imports` tool: what a file imports and where each specifier resolves.
 *
 * Reuses the extractor references and the workspace index; no second parser is
 * involved. `export … from` statements are labelled `reexp` by inspecting the
 * source line of the reference.
 */

import { LIMITS } from '../../config.js';
import type { Reference } from '../../model/outline.js';
import { ProjectIndex, resolveFileReferences } from '../../refs/project-index/index.js';
import { readSourceFile } from '../../util/fs.js';
import { displayPath } from '../../util/paths.js';
import { escapeForDisplay, truncate } from '../../util/text.js';
import type { ToolContext } from '../context.js';
import { textResult } from '../result.js';
import type { ImportsArgs } from './schema.js';
import { loadModules } from './target.js';

export async function runImports(context: ToolContext, args: ImportsArgs) {
  const loaded = await loadModules(context, {
    ...(args.path === undefined ? {} : { path: args.path }),
    ...(args.depth === undefined ? {} : { depth: args.depth }),
    ...(args.include === undefined ? {} : { include: args.include }),
    ...(args.exclude === undefined ? {} : { exclude: args.exclude }),
    ...(args.languages === undefined ? {} : { languages: args.languages }),
    symbols: false,
    detailed: true,
  });

  const index = ProjectIndex.build(loaded.root);
  const groups: Array<{ rel: string; rows: ImportRow[] }> = [];
  let total = 0;
  let referenceLimitedFiles = 0;

  for (const file of loaded.files) {
    if (file.outline.referencesTruncated === true) {
      referenceLimitedFiles += 1;
    }
    const references = resolveFileReferences(
      file.outline.references,
      file.abs,
      file.language,
      loaded.root,
      index,
      new Set<string>(),
    ).filter((reference) => reference.kind === 'import' || reference.kind === 'require');
    if (references.length === 0) {
      continue;
    }
    const lines = readLines(file.abs, context.maxFileBytes);
    const rows: ImportRow[] = [];
    for (const reference of references) {
      const reexport = lines === undefined ? false : isReexport(lines[reference.line - 1] ?? '');
      if (reexport && args.include_reexports === false) {
        continue;
      }
      if (args.resolved === true && reference.path === undefined) {
        continue;
      }
      if (args.resolved === false && reference.path !== undefined) {
        continue;
      }
      if (args.external === true && reference.external !== true) {
        continue;
      }
      if (args.external === false && reference.external === true) {
        continue;
      }
      if (args.dynamic === true && reference.dynamic !== true) {
        continue;
      }
      if (args.dynamic === false && reference.dynamic === true) {
        continue;
      }
      rows.push({ reference, reexport });
    }
    if (rows.length === 0) {
      continue;
    }
    rows.sort((left, right) => left.reference.line - right.reference.line || left.reference.name.localeCompare(right.reference.name));
    groups.push({ rel: displayPath(file.abs, loaded.root), rows });
    total += rows.length;
  }

  const grouped = args.group !== false;
  const lines: string[] = [
    `imports  (${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} import${total === 1 ? '' : 's'})`,
  ];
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
    for (const line of grouped ? formatGroups(group.rows) : group.rows.map(formatRow)) {
      if (!push(line)) {
        break;
      }
    }
    if (truncated) {
      break;
    }
  }

  if (groups.length === 0) {
    lines.push('(no imports)');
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
    `[${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} import${total === 1 ? '' : 's'} · ` +
      `${loaded.scannedFiles} scanned · ${loaded.elapsedMs} ms]`,
  );
  return textResult(lines.join('\n'));
}

interface ImportRow {
  reference: Reference;
  reexport: boolean;
}

function formatRow(row: ImportRow): string {
  const { reference } = row;
  const label = labelOf(row);
  return `  :${reference.line}  ${label.padEnd(5)} ${nameOf(reference)} from ${specifierOf(reference)}${targetOf(reference)}`;
}

/** Collapse rows that share a specifier, label and target into one line. */
function formatGroups(rows: ImportRow[]): string[] {
  if (rows.length <= 1) {
    return rows.map(formatRow);
  }
  const byKey = new Map<string, ImportRow[]>();
  const keys: string[] = [];
  for (const row of rows) {
    const key = `${labelOf(row)}\u0000${row.reference.source ?? ''}\u0000${row.reference.path ?? ''}\u0000${row.reference.external === true ? 'e' : ''}`;
    const existing = byKey.get(key);
    if (existing === undefined) {
      byKey.set(key, [row]);
      keys.push(key);
    } else {
      existing.push(row);
    }
  }
  return keys.map((key) => {
    const grouped = byKey.get(key) ?? [];
    if (grouped.length === 1) {
      return formatRow(grouped[0] as ImportRow);
    }
    const first = grouped[0] as ImportRow;
    const label = labelOf(first);
    const lines = [...new Set(grouped.map((row) => row.reference.line))].sort((a, b) => a - b);
    const lineLabel =
      lines.length > 3 ? `${lines[0]}-${lines[lines.length - 1]}` : lines.join(',');
    const names = [
      ...new Set(
        grouped
          .map((row) => nameOf(row.reference))
          .sort((left, right) => left.localeCompare(right)),
      ),
    ];
    return `  :${lineLabel}  ${label.padEnd(5)} { ${names.join(', ')} } from ${specifierOf(first.reference)}${targetOf(first.reference)}`;
  });
}

function labelOf(row: ImportRow): string {
  return row.reference.dynamic === true ? 'dyn' : row.reexport ? 'reexp' : row.reference.kind === 'require' ? 'req' : 'imp';
}

function nameOf(reference: Reference): string {
  const alias =
    reference.alias !== undefined && reference.alias !== reference.name
      ? ` as ${escapeForDisplay(reference.alias)}`
      : '';
  return `${escapeForDisplay(reference.name)}${alias}`;
}

function specifierOf(reference: Reference): string {
  return reference.source === undefined ? '(no specifier)' : `"${truncate(escapeForDisplay(reference.source), 120)}"`;
}

function targetOf(reference: Reference): string {
  return reference.path !== undefined
    ? `  -> ${reference.path}`
    : reference.external === true
      ? '  (external)'
      : '';
}

function isReexport(line: string): boolean {
  return /^\s*export\b[^;]*\bfrom\b/u.test(line);
}

function readLines(abs: string, maxBytes: number): string[] | undefined {
  try {
    return readSourceFile(abs, maxBytes).text.split(/\r?\n/u);
  } catch {
    return undefined;
  }
}
