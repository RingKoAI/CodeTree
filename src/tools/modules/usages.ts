/**
 * `usages` tool: reverse lookup for a symbol name.
 *
 * Type positions are resolved through the same workspace index as `outline`;
 * call sites are collected by the extractors and matched by name (receiver
 * types are not inferred). Use `target` to restrict resolved references to one
 * file when the same short name exists in several modules.
 */

import { LIMITS } from '../../config.js';
import type { Reference } from '../../model/outline.js';
import { ProjectIndex, resolveFileReferences } from '../../refs/project-index/index.js';
import { readSourceFile } from '../../util/fs.js';
import { displayPath, resolveRequestedPath } from '../../util/paths.js';
import { escapeForDisplay, truncate } from '../../util/text.js';
import type { ToolContext } from '../context.js';
import { textResult } from '../result.js';
import type { UsagesArgs } from './schema.js';
import { loadModules } from './target.js';

interface UsageRow {
  line: number;
  text: string;
}

export async function runUsages(context: ToolContext, args: UsagesArgs) {
  const loaded = await loadModules(context, {
    ...(args.path === undefined ? {} : { path: args.path }),
    depth: args.depth ?? LIMITS.maxDepth,
    ...(args.include === undefined ? {} : { include: args.include }),
    ...(args.exclude === undefined ? {} : { exclude: args.exclude }),
    ...(args.languages === undefined ? {} : { languages: args.languages }),
    symbols: false,
    detailed: true,
    contains: args.name,
  });
  const index = ProjectIndex.build(loaded.root);
  const target = args.target === undefined ? undefined : resolveTarget(args.target, context, loaded.root);
  const includeCalls = args.include_calls ?? true;
  const includeImports = args.include_imports ?? false;

  const groups: Array<{ rel: string; rows: UsageRow[] }> = [];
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
    );
    let sourceLines: string[] | undefined;
    const rows: UsageRow[] = [];
    for (const reference of references) {
      if (reference.kind === 'call') {
        if (!includeCalls || reference.name !== args.name) {
          continue;
        }
        sourceLines ??= readLines(file.abs, context.maxFileBytes);
        const snippet = sourceLines?.[reference.line - 1]?.trim() ?? reference.name;
        rows.push({
          line: reference.line,
          text: `call  ${truncate(escapeForDisplay(snippet.replace(/\t/gu, '  ')), 160)}`,
        });
        continue;
      }
      if ((reference.kind === 'import' || reference.kind === 'require') && !includeImports) {
        continue;
      }
      if (reference.name !== args.name) {
        continue;
      }
      if (target !== undefined && reference.path !== target) {
        continue;
      }
      rows.push({ line: reference.line, text: formatReference(reference) });
    }
    if (rows.length === 0) {
      continue;
    }
    rows.sort((left, right) => left.line - right.line || left.text.localeCompare(right.text));
    groups.push({ rel: displayPath(file.abs, loaded.root), rows });
    total += rows.length;
  }

  const lines: string[] = [
    `usages "${escapeForDisplay(args.name)}"  (${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} reference${total === 1 ? '' : 's'})`,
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
    for (const row of group.rows) {
      if (!push(`  :${row.line}  ${row.text}`)) {
        break;
      }
    }
    if (truncated) {
      break;
    }
  }

  if (groups.length === 0) {
    lines.push('(no usages)');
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
    `[${groups.length} file${groups.length === 1 ? '' : 's'} · ${total} reference${total === 1 ? '' : 's'} · ` +
      `${loaded.scannedFiles} scanned · ${loaded.elapsedMs} ms]`,
  );
  return textResult(lines.join('\n'));
}

function formatReference(reference: Reference): string {
  const label = reference.kind.padEnd(5);
  const source =
    reference.source === undefined ? '' : ` from "${truncate(escapeForDisplay(reference.source), 100)}"`;
  const path = reference.path === undefined ? (reference.external === true ? '  (external)' : '') : `  -> ${reference.path}`;
  return `${label} ${escapeForDisplay(reference.name)}${source}${path}`;
}

function resolveTarget(raw: string, context: ToolContext, root: string): string | undefined {
  try {
    const resolved = resolveRequestedPath(raw, context.roots, 'file');
    return displayPath(resolved.real, root);
  } catch {
    return undefined;
  }
}

function readLines(abs: string, maxBytes: number): string[] | undefined {
  try {
    return readSourceFile(abs, maxBytes).text.split(/\r?\n/u);
  } catch {
    return undefined;
  }
}
