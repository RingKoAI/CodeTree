/**
 * Unicode tree renderer.
 *
 * The output is optimised for an agent's context window: one row per
 * implementation, declaration text first, then line range, visibility and a
 * one-sentence purpose when documentation exists.
 */

import { LIMITS } from '../config.js';
import type { LanguageId, Reference, SymbolKind, SymbolNode } from '../model/outline.js';
import type { ScanStats } from '../scan/walker.js';
import { escapeForDisplay, truncate } from '../util/text.js';
import type { CollectedDir, CollectedFile, CollectStats } from './collect.js';
import { renderReferenceLines } from './references.js';

export interface TreeRenderOptions {
  /** Path shown on the first row, relative to the workspace root. */
  displayRoot: string;
  maxChars: number;
  docs: boolean;
  walkStats: ScanStats;
  elapsedMs: number;
  /** Resolved references of a single-file outline, rendered after the symbols. */
  references?: readonly Reference[];
  /** True when the per-file reference cap dropped rows. */
  referencesTruncated?: boolean;
}

export interface TreeRenderResult {
  text: string;
  chars: number;
  truncated: string[];
}

const KIND_ABBREVIATION: Record<SymbolKind, string> = {
  namespace: 'ns',
  module: 'mod',
  class: 'cls',
  interface: 'iface',
  trait: 'trait',
  record: 'record',
  enum: 'enum',
  type: 'type',
  annotation: 'anno',
  object: 'obj',
  function: 'fn',
  method: 'meth',
  constructor: 'ctor',
  getter: 'get',
  setter: 'set',
  property: 'prop',
  field: 'field',
  constant: 'const',
  variable: 'var',
};

const FOOTER_RESERVE = 220;

class LineWriter {
  private readonly lines: string[] = [];
  private used = 0;
  private readonly limit: number;
  truncated = false;

  constructor(limit: number) {
    this.limit = limit;
  }

  push(line: string): boolean {
    const cost = line.length + 1;
    if (this.used + cost > this.limit) {
      this.truncated = true;
      return false;
    }
    this.lines.push(line);
    this.used += cost;
    return true;
  }

  get chars(): number {
    return this.used;
  }

  appendFooter(line: string): void {
    this.lines.push(line);
    this.used += line.length + 1;
  }

  toString(): string {
    return this.lines.join('\n');
  }
}

export function renderTree(
  collected: CollectedDir,
  collectStats: CollectStats,
  options: TreeRenderOptions,
): TreeRenderResult {
  const writer = new LineWriter(Math.max(LIMITS.minChars, options.maxChars - FOOTER_RESERVE));
  const truncated = new Set<string>(collectStats.truncated);

  const rootLabel = options.displayRoot === '.' ? '.' : `${options.displayRoot}/`;
  writer.push(rootLabel);

  renderDirChildren(collected, '', writer, options, truncated);

  if (options.references !== undefined && options.references.length > 0) {
    writer.push('');
    for (const line of renderReferenceLines(options.references, {
      truncated: options.referencesTruncated === true,
    })) {
      if (!writer.push(line)) {
        truncated.add('max_chars');
        break;
      }
    }
  }

  if (truncated.has('max_chars')) {
    writer.push('... (output budget reached; narrow the path, lower depth, or raise max_chars)');
  }

  const footer = buildFooter(collectStats, options, truncated);
  let text = writer.toString();
  if (text.length > 0) {
    text += '\n';
  }
  text += footer;

  return {
    text,
    chars: text.length,
    truncated: [...truncated].sort(),
  };
}

function renderDirChildren(
  node: CollectedDir,
  prefix: string,
  writer: LineWriter,
  options: TreeRenderOptions,
  truncated: Set<string>,
): void {
  const entries: Array<{ kind: 'dir' | 'file'; dir?: CollectedDir; file?: CollectedFile }> = [
    ...node.dirs.map((dir) => ({ kind: 'dir' as const, dir })),
    ...node.files.map((file) => ({ kind: 'file' as const, file })),
  ];

  if (entries.length === 0 && node.dir.rel === '.') {
    writer.push('(no supported source files under this path)');
    return;
  }

  for (let index = 0; index < entries.length; index += 1) {
    const entry = entries[index];
    if (entry === undefined) {
      break;
    }
    const last = index === entries.length - 1;
    const branch = last ? '└─ ' : '├─ ';
    const childPrefix = `${prefix}${last ? '   ' : '│  '}`;

    if (entry.kind === 'dir' && entry.dir !== undefined) {
      const marker = entry.dir.truncated ? '  ...' : '';
      if (!writer.push(`${prefix}${branch}${escapeForDisplay(entry.dir.dir.name)}/${marker}`)) {
        truncated.add('max_chars');
        return;
      }
      renderDirChildren(entry.dir, childPrefix, writer, options, truncated);
      if (writer.truncated) {
        truncated.add('max_chars');
        return;
      }
      continue;
    }

    if (entry.kind === 'file' && entry.file !== undefined) {
      renderFile(entry.file, prefix, branch, childPrefix, writer, options, truncated);
      if (writer.truncated) {
        truncated.add('max_chars');
        return;
      }
    }
  }
}

function renderFile(
  collected: CollectedFile,
  prefix: string,
  branch: string,
  childPrefix: string,
  writer: LineWriter,
  options: TreeRenderOptions,
  truncated: Set<string>,
): void {
  const { file, outline } = collected;
  if (outline.error !== undefined) {
    if (!writer.push(`${prefix}${branch}${escapeForDisplay(file.name)}  ! ${truncate(outline.error, 100)}`)) {
      truncated.add('max_chars');
    }
    return;
  }

  const totalSymbols = countSymbols(outline.symbols);
  const referenceCount = outline.references.length;
  const detailParts: string[] = [
    totalSymbols === 0 ? 'no symbols' : `${totalSymbols} sym${totalSymbols === 1 ? '' : 's'}`,
    `${outline.lines} L`,
  ];
  if (referenceCount > 0) {
    detailParts.push(`${referenceCount} refs`);
  }
  const detail = detailParts.join(' · ');
  if (!writer.push(`${prefix}${branch}${escapeForDisplay(file.name)}  (${detail})`)) {
    truncated.add('max_chars');
    return;
  }

  renderSymbols(collected.symbols, childPrefix, writer, options, truncated);
}

function renderSymbols(
  symbols: readonly SymbolNode[],
  prefix: string,
  writer: LineWriter,
  options: TreeRenderOptions,
  truncated: Set<string>,
): void {
  for (let index = 0; index < symbols.length; index += 1) {
    const symbol = symbols[index];
    if (symbol === undefined) {
      continue;
    }
    const last = index === symbols.length - 1;
    const branch = last ? '└─ ' : '├─ ';
    const childPrefix = `${prefix}${last ? '   ' : '│  '}`;
    if (!writer.push(`${prefix}${branch}${symbolLabel(symbol, options.docs)}`)) {
      truncated.add('max_chars');
      return;
    }
    if (symbol.children !== undefined && symbol.children.length > 0) {
      renderSymbols(symbol.children, childPrefix, writer, options, truncated);
      if (writer.truncated) {
        return;
      }
    }
  }
}

export function symbolLabel(symbol: SymbolNode, docs: boolean): string {
  const kind = KIND_ABBREVIATION[symbol.kind];
  const signature = symbol.signature.length > 0 ? symbol.signature : symbol.name;
  let text = `${kind} ${escapeForDisplay(signature)}`;
  const range = symbol.endLine !== symbol.startLine ? `:${symbol.startLine}-${symbol.endLine}` : `:${symbol.startLine}`;
  text += `  ${range}`;
  const marker = visibilityMarker(symbol);
  if (marker !== undefined) {
    text += `  ${marker}`;
  }
  if (docs && symbol.doc !== undefined && symbol.doc.length > 0) {
    text += `  "${escapeQuotes(truncate(symbol.doc, LIMITS.maxDocChars))}"`;
  }
  return text;
}

function visibilityMarker(symbol: SymbolNode): string | undefined {
  if (symbol.exported === true || symbol.visibility === 'public') {
    return 'pub';
  }
  switch (symbol.visibility) {
    case 'private':
      return 'priv';
    case 'protected':
      return 'prot';
    case 'internal':
      return 'intl';
    default:
      return undefined;
  }
}

function escapeQuotes(value: string): string {
  return value.replace(/"/gu, "'");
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

function buildFooter(
  collectStats: CollectStats,
  options: TreeRenderOptions,
  truncated: ReadonlySet<string>,
): string {
  const parts: string[] = [
    `${collectStats.files} file${collectStats.files === 1 ? '' : 's'}`,
  ];
  if (collectStats.directories > 0) {
    parts.push(`${collectStats.directories} dir${collectStats.directories === 1 ? '' : 's'}`);
  }
  parts.push(`${collectStats.symbols} symbol${collectStats.symbols === 1 ? '' : 's'}`);
  if (collectStats.languages.length > 0) {
    parts.push(collectStats.languages.map(languageShortLabel).join('/'));
  }
  if (collectStats.parseFailures > 0) {
    parts.push(`${collectStats.parseFailures} unparsed file${collectStats.parseFailures === 1 ? '' : 's'}`);
  }
  if (collectStats.syntaxErrors > 0) {
    parts.push(`${collectStats.syntaxErrors} syntax errors`);
  }
  if (options.walkStats.symlinksSkipped > 0) {
    parts.push(`${options.walkStats.symlinksSkipped} symlinks skipped`);
  }
  const scanLimited = options.walkStats.hitFileLimit || options.walkStats.hitDirLimit || options.walkStats.deadlineHit;
  if (scanLimited) {
    parts.push('scan limited');
  }
  parts.push(`${options.elapsedMs} ms`);

  let footer = `[${parts.join(' · ')}]`;
  if (truncated.size > 0) {
    footer += `\ntruncated: ${[...truncated].sort().join(', ')}`;
  }
  return footer;
}

function languageShortLabel(language: LanguageId): string {
  switch (language) {
    case 'typescript':
      return 'ts';
    case 'tsx':
      return 'tsx';
    case 'javascript':
      return 'js';
    case 'python':
      return 'py';
    case 'java':
      return 'java';
    case 'kotlin':
      return 'kt';
    default:
      return language;
  }
}
