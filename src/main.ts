#!/usr/bin/env node
/**
 * CodeTree MCP server entry point.
 *
 * Three modes:
 *   codetree                     serve the MCP protocol over stdio
 *   codetree --print <path>      print one outline tree (debugging / CLI use)
 *   codetree grep <pattern>      grep-style text search (CLI use)
 *
 * stdout carries either the MCP protocol or the printed output; diagnostics go to
 * stderr so a client never sees a stray log line on the protocol stream.
 */

import path from 'node:path';

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import {
  ENV_DEBUG,
  ENV_GRAMMAR_DIR,
  ENV_MAX_CHARS,
  ENV_ROOTS,
  LIMITS,
  SERVER_NAME,
  SERVER_VERSION,
} from './config.js';
import { toToolError } from './errors.js';
import { debug, fatal, setDebug, warn } from './log.js';
import { OutlineCache } from './parse/cache.js';
import { GrammarLoader } from './parse/loader.js';
import { OutlineService } from './parse/parse-file.js';
import type { ToolContext } from './tools/context.js';
import { readFileInputSchema, runReadFile } from './tools/file.js';
import { grepInputSchema, runGrep, type GrepArgs } from './tools/grep.js';
import { outlineInputSchema, runOutline, type OutlineArgs } from './tools/outline.js';
import { errorResult } from './tools/result.js';
import { runSearch, searchInputSchema } from './tools/search.js';
import { createRootSet, isWithin, resolveRequestedPath } from './util/paths.js';

interface PrintOptions {
  target: string;
  depth?: number;
  format: 'tree' | 'json';
  references: boolean;
}

interface GrepCliOptions {
  pattern: string;
  path?: string;
  regex: boolean;
  caseSensitive: boolean;
  word: boolean;
  context: number;
  maxCount: number;
  filesWithMatches: boolean;
  count: boolean;
  include: string[];
  exclude: string[];
  includeHidden: boolean;
  maxChars?: number;
}

interface Options {
  roots: string[];
  grammarDir?: string;
  debug: boolean;
  outputBudget: number;
  print?: PrintOptions;
  grep?: GrepCliOptions;
  help: boolean;
  version: boolean;
}

const HELP = `codetree ${SERVER_VERSION} - semantic code outline MCP server

Usage:
  codetree                      serve MCP over stdio
  codetree --print <path>       print the outline tree for a file or directory
  codetree grep <pattern> [path]  grep-style text search

Options:
  --roots <paths>        workspace roots (CODETREE_ROOTS, separated by "${path.delimiter}")
  --grammar-dir <dir>    directory holding tree-sitter WASM grammars
  --max-chars <n>        default output budget per tool result
  --depth <n>            directory levels expanded by --print (default ${LIMITS.defaultDepth})
  --format <tree|json>   --print output format (default tree)
  --no-refs              omit the reference block for single-file --print
  --debug                write diagnostics to stderr
  -h, --help             show this help
  -V, --version          show the server version

Grep options:
  -i, --ignore-case      case-insensitive match (grep is case-sensitive by default)
  -F, --fixed-strings    treat the pattern as a literal string (default is regex)
  -w, --word-regexp      match whole words only
  -C, --context <n>      lines of context before and after each match
  -m, --max-count <n>    stop after n matching lines (default ${LIMITS.defaultGrepMatches})
  -l, --files-with-matches  print only file names
  -c, --count            print matching-line counts per file
  --include <glob>       only search files matching the glob (repeatable)
  --exclude <glob>       skip files matching the glob (repeatable)
  --hidden               include hidden files and directories

Environment:
  CODETREE_ROOTS         workspace roots, separated by "${path.delimiter}"
  CODETREE_GRAMMAR_DIR   directory holding tree-sitter WASM grammars
  CODETREE_MAX_CHARS     default output budget per tool result
  CODETREE_DEBUG=1       write diagnostics to stderr
`;

function baseOptions(): Options {
  const options: Options = {
    roots: [],
    debug: process.env[ENV_DEBUG] === '1',
    outputBudget: readBudget(process.env[ENV_MAX_CHARS]),
    help: false,
    version: false,
  };
  const envRoots = process.env[ENV_ROOTS];
  if (envRoots !== undefined && envRoots.length > 0) {
    options.roots = splitRoots(envRoots);
  }
  const grammarDir = process.env[ENV_GRAMMAR_DIR];
  if (grammarDir !== undefined && grammarDir.length > 0) {
    options.grammarDir = grammarDir;
  }
  return options;
}

function parseArguments(argv: readonly string[]): Options {
  if (argv[0] === 'grep') {
    return parseGrepArguments(argv.slice(1));
  }
  const options = baseOptions();

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const takeValue = (): string => {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new Error(`Missing value for ${String(argument)}`);
      }
      index += 1;
      return value;
    };
    switch (argument) {
      case '--roots':
        options.roots = splitRoots(takeValue());
        break;
      case '--grammar-dir':
        options.grammarDir = takeValue();
        break;
      case '--max-chars':
        options.outputBudget = readBudget(takeValue());
        break;
      case '--debug':
        options.debug = true;
        break;
      case '--print':
      case '-p': {
        const target = takeValue();
        options.print = { target, format: 'tree', references: true };
        break;
      }
      case '--depth': {
        const depth = Number.parseInt(takeValue(), 10);
        if (!Number.isInteger(depth) || depth < LIMITS.minDepth || depth > LIMITS.maxDepth) {
          throw new Error(`--depth must be between ${LIMITS.minDepth} and ${LIMITS.maxDepth}`);
        }
        if (options.print === undefined) {
          throw new Error('--depth is only valid together with --print');
        }
        options.print.depth = depth;
        break;
      }
      case '--format': {
        const format = takeValue();
        if (format !== 'tree' && format !== 'json') {
          throw new Error('--format must be "tree" or "json"');
        }
        if (options.print === undefined) {
          throw new Error('--format is only valid together with --print');
        }
        options.print.format = format;
        break;
      }
      case '--no-refs':
        if (options.print !== undefined) {
          options.print.references = false;
        }
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--version':
      case '-V':
        options.version = true;
        break;
      default:
        throw new Error(`Unknown argument: ${argument}`);
    }
  }

  return options;
}

function splitRoots(value: string): string[] {
  return value
    .split(path.delimiter)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function parseGrepArguments(argv: readonly string[]): Options {
  const options = baseOptions();
  const grep: GrepCliOptions = {
    pattern: '',
    regex: true,
    caseSensitive: true,
    word: false,
    context: 0,
    maxCount: LIMITS.defaultGrepMatches,
    filesWithMatches: false,
    count: false,
    include: [],
    exclude: [],
    includeHidden: false,
  };
  const positional: string[] = [];

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? '';
    const takeValue = (): string => {
      const value = argv[index + 1];
      if (value === undefined) {
        throw new Error(`Missing value for ${argument}`);
      }
      index += 1;
      return value;
    };
    switch (argument) {
      case '-i':
      case '--ignore-case':
        grep.caseSensitive = false;
        break;
      case '-F':
      case '--fixed-strings':
        grep.regex = false;
        break;
      case '-w':
      case '--word-regexp':
        grep.word = true;
        break;
      case '-l':
      case '--files-with-matches':
        grep.filesWithMatches = true;
        break;
      case '-c':
      case '--count':
        grep.count = true;
        break;
      case '-C':
      case '--context': {
        const value = Number.parseInt(takeValue(), 10);
        if (!Number.isInteger(value) || value < 0 || value > LIMITS.maxContextLines) {
          throw new Error(`--context must be between 0 and ${LIMITS.maxContextLines}`);
        }
        grep.context = value;
        break;
      }
      case '-m':
      case '--max-count': {
        const value = Number.parseInt(takeValue(), 10);
        if (!Number.isInteger(value) || value < 1 || value > LIMITS.maxGrepMatches) {
          throw new Error(`--max-count must be between 1 and ${LIMITS.maxGrepMatches}`);
        }
        grep.maxCount = value;
        break;
      }
      case '--include':
        grep.include.push(takeValue());
        break;
      case '--exclude':
        grep.exclude.push(takeValue());
        break;
      case '--hidden':
        grep.includeHidden = true;
        break;
      case '--max-chars':
        options.outputBudget = readBudget(takeValue());
        grep.maxChars = options.outputBudget;
        break;
      case '--roots':
        options.roots = splitRoots(takeValue());
        break;
      case '--grammar-dir':
        options.grammarDir = takeValue();
        break;
      case '--debug':
        options.debug = true;
        break;
      case '--help':
      case '-h':
        options.help = true;
        break;
      case '--version':
      case '-V':
        options.version = true;
        break;
      case '--':
        for (index += 1; index < argv.length; index += 1) {
          positional.push(argv[index] ?? '');
        }
        break;
      default:
        if (argument.startsWith('-') && argument.length > 1) {
          throw new Error(`Unknown argument: ${argument}`);
        }
        positional.push(argument);
    }
  }

  if (options.help || options.version) {
    return options;
  }
  if (positional.length === 0) {
    throw new Error('grep requires a pattern');
  }
  if (positional.length > 2) {
    throw new Error('grep accepts a pattern and an optional path');
  }
  grep.pattern = positional[0] ?? '';
  const target = positional[1];
  if (target !== undefined) {
    grep.path = target;
  }
  options.grep = grep;
  return options;
}

function readBudget(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return LIMITS.defaultOutlineChars;
  }
  return Math.min(Math.max(parsed, LIMITS.minChars), LIMITS.maxChars);
}

function createContext(options: Options): ToolContext {
  const rootSet = createRootSet(options.roots);
  const loader = new GrammarLoader(options.grammarDir);
  const cache = new OutlineCache();
  const service = new OutlineService(loader, cache, LIMITS.maxFileBytes);
  return {
    roots: rootSet,
    loader,
    cache,
    service,
    maxFileBytes: LIMITS.maxFileBytes,
    outputBudget: options.outputBudget,
  };
}

async function main(): Promise<void> {
  let options: Options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    fatal(error instanceof Error ? error.message : 'invalid arguments');
    process.stderr.write(`\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  setDebug(options.debug);

  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
    return;
  }

  if (options.print !== undefined && options.roots.length === 0) {
    options.roots = [defaultRootFor(options.print.target)];
  }

  let context: ToolContext;
  try {
    context = createContext(options);
  } catch (error) {
    fatal(toToolError(error).message);
    process.exitCode = 1;
    return;
  }

  if (options.print !== undefined) {
    await printOnce(context, options.print);
    return;
  }

  if (options.grep !== undefined) {
    await grepOnce(context, options.grep);
    return;
  }

  await serve(context);
}

/** Use the working directory when the target is inside it, so paths stay relative to the project. */
function defaultRootFor(target: string): string {
  const absolute = path.resolve(process.cwd(), target);
  if (isWithin(process.cwd(), absolute)) {
    return process.cwd();
  }
  const looksLikeFile = /\.[A-Za-z0-9]+$/u.test(path.basename(absolute));
  return looksLikeFile ? path.dirname(absolute) : absolute;
}

async function printOnce(context: ToolContext, print: PrintOptions): Promise<void> {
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

async function grepOnce(context: ToolContext, grep: GrepCliOptions): Promise<void> {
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

async function serve(context: ToolContext): Promise<void> {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'codetree renders source code as an implementation tree. Call "outline" first: each row is one class, function, method or field with its line range, visibility and a one-sentence purpose from the doc comment, and a single-file outline also lists the resolved references (imports, supertypes, field/parameter types). Then call "read_file" with start_line/end_line to read one implementation, "search" to find a declaration across the workspace, or "grep" to search text lines with grep-style flags.',
    },
  );

  server.registerTool(
    'outline',
    {
      title: 'Code outline tree',
      description:
        'Render a code outline tree for a directory or a file. Each row is one implementation with doc-comment purpose, line range and visibility. Single-file outlines append the resolved reference list (imports, extends/implements, field, parameter, return and new types), showing which classes the file depends on.',
      inputSchema: outlineInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runOutline(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'read_file',
    {
      title: 'Read file with outline',
      description:
        'Read a source file with line numbers, prefixed by its symbol outline. Use after "outline" to inspect one implementation; pass start_line/end_line from the outline to keep the result small.',
      inputSchema: readFileInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runReadFile(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'search',
    {
      title: 'Search declarations or text',
      description:
        'Search declarations by name, signature or documentation (default), or search source text. Symbol results carry the declaration row with file:line and purpose; text results carry matching lines. Use it to locate a class or function before outlining its file.',
      inputSchema: searchInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runSearch(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'grep',
    {
      title: 'Grep text lines',
      description:
        'Search text lines with grep-style output (`path:line: text`). Supports literal or regex patterns, case sensitivity, whole words, context lines, per-file counts and files-with-matches; unlike "search" it walks every readable text file, not just supported source code.',
      inputSchema: grepInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runGrep(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  const missing = context.loader.missingGrammars();
  if (missing.length > 0) {
    warn(
      `missing grammars: ${missing.join(', ')}. Searched: ${context.loader.searchDirectories().join(', ')}. ` +
        'Run "pnpm build" or set CODETREE_GRAMMAR_DIR.',
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  debug(`${SERVER_NAME} ${SERVER_VERSION} serving on stdio, roots: ${context.roots.roots.join(', ')}`);

  void context.loader.warmup().catch(() => {
    // Warmup failures are reported by the tool that needs the grammar.
  });

  const shutdown = (): void => {
    void server.close().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main().catch((error: unknown) => {
  fatal(error instanceof Error ? error.message : 'unexpected error');
  process.exit(1);
});
