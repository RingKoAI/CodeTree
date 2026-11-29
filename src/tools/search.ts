/**
 * `search` tool: find declarations by name/signature/doc, or find text in code.
 *
 * Symbol search is the default: an agent looking for "where is X" gets a row
 * with the declaration, its line and its one-sentence purpose, which is enough
 * to decide whether to open the file.
 */

import { z } from 'zod';

import { DEFAULT_EXCLUDES, LIMITS } from '../config.js';
import { ToolError } from '../errors.js';
import { ALL_SYMBOL_KINDS, type LanguageId, type SymbolKind, type SymbolNode } from '../model/outline.js';
import { languageForFile } from '../parse/registry.js';
import { scanDirectory, type DirNode, type FileNode, type ScanOptions } from '../scan/walker.js';
import { readSourceFile } from '../util/fs.js';
import { resolveRequestedPath } from '../util/paths.js';
import { symbolLabel } from '../render/tree.js';
import { escapeForDisplay, truncate } from '../util/text.js';
import type { ToolContext } from './context.js';
import { textResult } from './result.js';

const LANGUAGE_VALUES = ['typescript', 'tsx', 'javascript', 'python', 'java', 'kotlin'] as const;
const symbolKindSchema = z.enum(ALL_SYMBOL_KINDS as unknown as [SymbolKind, ...SymbolKind[]]);

export const searchInputSchema = {
  query: z.string().min(1).max(512).describe('Text or regular expression to look for.'),
  path: z
    .string()
    .max(4_096)
    .optional()
    .describe('Directory or file to search, relative to a configured root. Defaults to the server working directory.'),
  mode: z
    .enum(['symbols', 'text'])
    .optional()
    .describe('"symbols" (default) searches names, signatures and documentation; "text" searches source lines.'),
  regex: z.boolean().optional().describe('Treat query as an ECMAScript regular expression. Default false (literal).'),
  case_sensitive: z.boolean().optional().describe('Match case-sensitively. Default false.'),
  languages: z
    .array(z.enum(LANGUAGE_VALUES))
    .max(LANGUAGE_VALUES.length)
    .optional()
    .describe('Restrict the search to these languages.'),
  kinds: z
    .array(symbolKindSchema)
    .max(ALL_SYMBOL_KINDS.length)
    .optional()
    .describe('Keep only these symbol kinds (symbols mode only).'),
  include: z.array(z.string().max(256)).max(32).optional().describe('Glob patterns files must match.'),
  exclude: z.array(z.string().max(256)).max(64).optional().describe('Additional glob patterns to exclude.'),
  include_hidden: z.boolean().optional().describe('Include hidden files and directories. Default false.'),
  limit: z
    .number()
    .int()
    .min(LIMITS.minSearchLimit)
    .max(LIMITS.maxSearchLimit)
    .optional()
    .describe(`Maximum matches (default ${LIMITS.defaultSearchLimit}).`),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Character budget for the result (default ${LIMITS.defaultSearchChars}).`),
};

export type SearchArgs = z.infer<z.ZodObject<typeof searchInputSchema>>;

interface SearchState {
  matcher: (text: string) => boolean;
  hits: string[];
  limit: number;
  truncated: boolean;
  files: number;
  directories: number;
  skippedLarge: number;
  matchedFiles: Set<string>;
  deadline: number;
  kinds: ReadonlySet<SymbolKind> | undefined;
  stopped: boolean;
}

export async function runSearch(context: ToolContext, args: SearchArgs) {
  const started = Date.now();
  const deadline = started + LIMITS.timeBudgetMs;
  const resolved = resolveRequestedPath(args.path ?? '.', context.roots, 'any');
  const matcher = buildMatcher(args.query, args.regex ?? false, args.case_sensitive ?? false);
  const mode = args.mode ?? 'symbols';

  const state: SearchState = {
    matcher,
    hits: [],
    limit: args.limit ?? LIMITS.defaultSearchLimit,
    truncated: false,
    files: 0,
    directories: 0,
    skippedLarge: 0,
    matchedFiles: new Set<string>(),
    deadline,
    kinds: args.kinds === undefined ? undefined : new Set<SymbolKind>(args.kinds),
    stopped: false,
  };

  if (resolved.kind === 'file') {
    const language = languageForFile(resolved.real);
    if (language === undefined) {
      throw new ToolError(
        'UNSUPPORTED_LANGUAGE',
        `Not a supported source file: ${resolved.display}. Use read_file for non-source files.`,
      );
    }
    const file: FileNode = {
      name: resolved.real.split(/[\\/]/u).pop() ?? resolved.real,
      rel: resolved.display,
      abs: resolved.real,
      language,
      bytes: 0,
    };
    state.directories = 1;
    await searchFile(context, file, mode, state);
  } else {
    const options: ScanOptions = {
      root: resolved.real,
      maxDepth: LIMITS.maxDepth,
      includeHidden: args.include_hidden ?? false,
      excludeNames: DEFAULT_EXCLUDES,
      include: args.include ?? [],
      exclude: args.exclude ?? [],
      maxFiles: LIMITS.maxScanFiles,
      maxDirs: LIMITS.maxScanDirs,
      deadline,
      ...(args.languages === undefined ? {} : { languages: new Set<LanguageId>(args.languages) }),
    };
    const scan = scanDirectory(options);
    state.directories = scan.stats.directories;
    await visitDir(context, scan.root, mode, state);
  }

  const elapsedMs = Date.now() - started;
  const budget = Math.min(args.max_chars ?? context.outputBudget, LIMITS.defaultSearchChars, LIMITS.maxChars);
  const lines: string[] = [];
  lines.push(`search "${escapeForDisplay(args.query)}"  (${mode}${args.regex === true ? ', regex' : ''})`);
  lines.push('');

  let used = lines.join('\n').length;
  let shown = 0;
  for (const hit of state.hits) {
    const cost = hit.length + 1;
    if (used + cost > budget) {
      state.truncated = true;
      break;
    }
    lines.push(hit);
    used += cost;
    shown += 1;
  }
  if (state.truncated) {
    lines.push(`... (${state.hits.length - shown} more match(es) not shown; raise max_chars or lower limit)`);
  }
  if (state.hits.length === 0) {
    lines.push('(no matches)');
  }

  const footer: string[] = [
    `${state.hits.length} match${state.hits.length === 1 ? '' : 'es'}`,
    `${state.matchedFiles.size} file${state.matchedFiles.size === 1 ? '' : 's'}`,
    `${state.files} file${state.files === 1 ? '' : 's'} scanned`,
    `${state.directories} dir${state.directories === 1 ? '' : 's'}`,
  ];
  if (state.skippedLarge > 0) {
    footer.push(`${state.skippedLarge} too large`);
  }
  if (state.stopped || Date.now() > deadline) {
    footer.push('search limited');
  }
  footer.push(`${elapsedMs} ms`);
  lines.push('', `[${footer.join(' · ')}]`);

  return textResult(lines.join('\n'));
}

async function visitDir(context: ToolContext, node: DirNode, mode: 'symbols' | 'text', state: SearchState): Promise<void> {
  if (state.stopped) {
    return;
  }
  for (const file of node.files) {
    if (state.stopped) {
      return;
    }
    if (Date.now() > state.deadline) {
      state.stopped = true;
      return;
    }
    await searchFile(context, file, mode, state);
  }
  for (const dir of node.dirs) {
    if (state.stopped) {
      return;
    }
    await visitDir(context, dir, mode, state);
  }
}

async function searchFile(
  context: ToolContext,
  file: FileNode,
  mode: 'symbols' | 'text',
  state: SearchState,
): Promise<void> {
  if (state.hits.length >= state.limit) {
    state.stopped = true;
    return;
  }
  state.files += 1;

  if (mode === 'symbols') {
    let outline;
    try {
      outline = await context.service.outline(file.abs, file.language);
    } catch {
      return;
    }
    if (outline.error !== undefined) {
      return;
    }
    const symbolHits: string[] = [];
    collectSymbolHits(outline.symbols, file.rel, state, symbolHits);
    if (symbolHits.length > 0) {
      state.matchedFiles.add(file.rel);
      for (const hit of symbolHits) {
        state.hits.push(hit);
        if (state.hits.length >= state.limit) {
          state.stopped = true;
          return;
        }
      }
    }
    return;
  }

  let source;
  try {
    source = readSourceFile(file.abs, context.maxFileBytes);
  } catch {
    state.skippedLarge += 1;
    return;
  }
  const lines = source.text.split(/\r?\n/u);
  let fileMatched = false;
  for (let index = 0; index < lines.length; index += 1) {
    const text = lines[index] ?? '';
    if (!state.matcher(text)) {
      continue;
    }
    if (state.hits.length >= state.limit) {
      state.stopped = true;
      return;
    }
    fileMatched = true;
    state.hits.push(`${file.rel}:${index + 1}: ${truncate(escapeForDisplay(text.replace(/\t/gu, '    ')).trim(), 200)}`);
  }
  if (fileMatched) {
    state.matchedFiles.add(file.rel);
  }
}

function collectSymbolHits(
  symbols: readonly SymbolNode[],
  relPath: string,
  state: SearchState,
  out: string[],
): void {
  if (state.stopped) {
    return;
  }
  for (const symbol of symbols) {
    if (state.kinds !== undefined && !state.kinds.has(symbol.kind)) {
      // Children may still match: walk them even when this node is filtered out.
      if (symbol.children !== undefined) {
        collectSymbolHits(symbol.children, relPath, state, out);
      }
      continue;
    }
    const haystack = `${symbol.name}\n${symbol.signature}\n${symbol.doc ?? ''}`;
    if (state.matcher(haystack)) {
      out.push(`${relPath}:${symbol.startLine}  ${symbolLabel(symbol, true)}`);
    }
    if (symbol.children !== undefined) {
      collectSymbolHits(symbol.children, relPath, state, out);
    }
  }
}

/** Compile the query once; invalid expressions become actionable errors. */
function buildMatcher(query: string, regex: boolean, caseSensitive: boolean): (text: string) => boolean {
  if (regex) {
    let expression: RegExp;
    try {
      expression = new RegExp(query, caseSensitive ? 'u' : 'iu');
    } catch (error) {
      throw new ToolError(
        'INVALID_ARGUMENT',
        `Invalid regular expression: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    return (text: string) => expression.test(text);
  }
  if (caseSensitive) {
    return (text: string) => text.includes(query);
  }
  const needle = query.toLowerCase();
  return (text: string) => text.toLowerCase().includes(needle);
}
