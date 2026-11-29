/**
 * CLI argument parsing and help text.
 */

import path from 'node:path';

import {
  ENV_DEBUG,
  ENV_GRAMMAR_DIR,
  ENV_MAX_CHARS,
  ENV_ROOTS,
  LIMITS,
  SERVER_VERSION,
} from '../config.js';

export interface PrintOptions {
  target: string;
  depth?: number;
  format: 'tree' | 'json';
  references: boolean;
}

export interface GrepCliOptions {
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

export interface Options {
  roots: string[];
  grammarDir?: string;
  debug: boolean;
  outputBudget: number;
  print?: PrintOptions;
  grep?: GrepCliOptions;
  help: boolean;
  version: boolean;
}

export const HELP = `codetree ${SERVER_VERSION} - semantic code outline MCP server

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

export function baseOptions(): Options {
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

export function parseArguments(argv: readonly string[]): Options {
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

export function readBudget(value: string | undefined): number {
  const parsed = value === undefined ? Number.NaN : Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) {
    return LIMITS.defaultOutlineChars;
  }
  return Math.min(Math.max(parsed, LIMITS.minChars), LIMITS.maxChars);
}
