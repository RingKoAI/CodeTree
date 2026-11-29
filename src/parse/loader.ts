/**
 * Lazy tree-sitter grammar loader.
 *
 * Grammars are WASM files shipped by `tree-sitter-wasms`. They are located via
 * an explicit override, an environment variable, the packaged `grammars/`
 * directory, or the dependency directory, in that order.
 */

import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

import { Language, Parser } from 'web-tree-sitter';

import { ENV_GRAMMAR_DIR, REQUIRED_GRAMMARS } from '../config.js';
import { ToolError } from '../errors.js';
import { debug } from '../log.js';
import type { LanguageId } from '../model/outline.js';

import { LANGUAGE_BY_ID } from './registry.js';

const requireFromHere = createRequire(import.meta.url);
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));

/** Resolve grammar search directories, most specific first. */
function grammarDirectories(explicitDir: string | undefined): string[] {
  const directories: string[] = [];
  if (explicitDir !== undefined && explicitDir.length > 0) {
    directories.push(path.resolve(explicitDir));
  }
  const fromEnv = process.env[ENV_GRAMMAR_DIR];
  if (fromEnv !== undefined && fromEnv.length > 0) {
    directories.push(path.resolve(fromEnv));
  }
  // Packaged layout: dist/parse/loader.js -> dist/grammars.
  directories.push(path.join(MODULE_DIR, '..', 'grammars'));
  directories.push(path.join(MODULE_DIR, 'grammars'));
  try {
    const packageJson = requireFromHere.resolve('tree-sitter-wasms/package.json');
    directories.push(path.join(path.dirname(packageJson), 'out'));
  } catch {
    // The dependency is optional at runtime when grammars are vendored.
  }
  return directories;
}

export class GrammarLoader {
  private readonly directories: string[];
  private init: Promise<void> | undefined;
  private readonly languages = new Map<LanguageId, Promise<Language>>();
  private readonly parsers = new Map<LanguageId, Parser>();

  constructor(explicitDir?: string) {
    this.directories = grammarDirectories(explicitDir);
  }

  /** Initialise the WASM runtime once. */
  async ready(): Promise<void> {
    this.init ??= this.initialize();
    return this.init;
  }

  private async initialize(): Promise<void> {
    let runtimeDirectory: string;
    try {
      // Resolve the package entry (the exports map does not expose package.json),
      // then use its directory: tree-sitter.wasm ships next to the JS runtime.
      runtimeDirectory = path.dirname(requireFromHere.resolve('web-tree-sitter'));
    } catch {
      runtimeDirectory = MODULE_DIR;
    }
    await Parser.init({
      locateFile: (file: string) => path.join(runtimeDirectory, file),
    });
    debug(`tree-sitter runtime initialised from ${runtimeDirectory}`);
  }

  /** Load every supported grammar; failures are reported to the operator. */
  async warmup(): Promise<void> {
    const ids = Object.keys(LANGUAGE_BY_ID) as LanguageId[];
    const results = await Promise.allSettled(ids.map(async (id) => this.language(id)));
    let failures = 0;
    for (const result of results) {
      if (result.status === 'rejected') {
        failures += 1;
        debug(`grammar warmup failed: ${String(result.reason)}`);
      }
    }
    debug(`grammar warmup complete, ${ids.length - failures}/${ids.length} languages ready`);
  }

  /** Load (and memoise) one language, failing with an actionable message. */
  async language(id: LanguageId): Promise<Language> {
    await this.ready();
    let pending = this.languages.get(id);
    if (pending === undefined) {
      pending = this.loadLanguage(id);
      this.languages.set(id, pending);
    }
    return pending;
  }

  private async loadLanguage(id: LanguageId): Promise<Language> {
    const definition = LANGUAGE_BY_ID[id];
    const file = this.locateGrammar(definition.grammar);
    if (file === undefined) {
      throw new ToolError(
        'GRAMMAR_UNAVAILABLE',
        `Grammar ${definition.grammar} was not found. Searched: ${this.directories.join(', ')}. Run "pnpm install" or set ${ENV_GRAMMAR_DIR}.`,
      );
    }
    try {
      return await Language.load(file);
    } catch (error) {
      throw new ToolError(
        'GRAMMAR_UNAVAILABLE',
        `Grammar ${definition.grammar} failed to load: ${error instanceof Error ? error.message : 'unknown error'}.`,
      );
    }
  }

  private locateGrammar(grammar: string): string | undefined {
    for (const directory of this.directories) {
      const candidate = path.join(directory, grammar);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
    return undefined;
  }

  /** Grammars that are required but were not found in any search directory. */
  missingGrammars(): string[] {
    return REQUIRED_GRAMMARS.filter((grammar) => this.locateGrammar(grammar) === undefined);
  }

  /** Directories searched for grammars, for diagnostics and error messages. */
  searchDirectories(): readonly string[] {
    return this.directories;
  }

  /** Get a parser configured for `id`; parsers are reused across calls. */
  async parserFor(id: LanguageId): Promise<Parser> {
    const language = await this.language(id);
    let parser = this.parsers.get(id);
    if (parser === undefined) {
      parser = new Parser();
      parser.setLanguage(language);
      this.parsers.set(id, parser);
    }
    return parser;
  }
}
