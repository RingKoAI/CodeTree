/**
 * File-to-outline pipeline: stat, cache, parse, extract, release.
 */

import fs from 'node:fs';

import { LIMITS } from '../config.js';
import { ToolError, toToolError } from '../errors.js';
import { debug } from '../log.js';
import type { FileOutline, LanguageId } from '../model/outline.js';
import { readSourceFile } from '../util/fs.js';
import { countErrorNodes } from './extract.js';
import type { OutlineCache } from './cache.js';
import type { GrammarLoader } from './loader.js';
import { LANGUAGE_BY_ID } from './registry.js';

export class OutlineService {
  private readonly loader: GrammarLoader;
  private readonly cache: OutlineCache;
  private readonly maxFileBytes: number;

  constructor(loader: GrammarLoader, cache: OutlineCache, maxFileBytes: number = LIMITS.maxFileBytes) {
    this.loader = loader;
    this.cache = cache;
    this.maxFileBytes = maxFileBytes;
  }

  /** Outline one file, reusing the cache when the file is unchanged. */
  async outline(realPath: string, language: LanguageId, detailed = false): Promise<FileOutline> {
    const definition = LANGUAGE_BY_ID[language];
    let stat: fs.Stats;
    try {
      stat = fs.statSync(realPath);
    } catch (error) {
      throw toToolError(error);
    }
    if (!stat.isFile()) {
      throw new ToolError('NOT_A_FILE', `Path is not a file: ${realPath}`);
    }
    if (stat.size > this.maxFileBytes) {
      return this.failure(realPath, language, stat.size, `file is ${stat.size} bytes, above the ${this.maxFileBytes} byte limit`);
    }

    const cached = detailed ? undefined : this.cache.get(realPath, { mtimeMs: stat.mtimeMs, size: stat.size });
    if (cached !== undefined) {
      return cached;
    }

    let source;
    try {
      source = readSourceFile(realPath, this.maxFileBytes);
    } catch (error) {
      const toolError = toToolError(error);
      return this.failure(realPath, language, stat.size, toolError.message);
    }

    const parser = await this.loader.parserFor(language);
    let tree;
    try {
      tree = parser.parse(source.text);
    } catch (error) {
      return this.failure(
        realPath,
        language,
        source.bytes,
        `parser failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    }
    if (tree === null) {
      return this.failure(realPath, language, source.bytes, 'parser returned no tree');
    }

    try {
      const started = Date.now();
      const extraction = definition.extract({ tree, source: source.text, language, detailed });
      const syntaxErrors = countErrorNodes(tree.rootNode);
      const outline: FileOutline = {
        path: realPath,
        language,
        symbols: extraction.symbols,
        references: extraction.references,
        ...(extraction.references.referencesTruncated === true ? { referencesTruncated: true } : {}),
        bytes: source.bytes,
        lines: source.lines,
        syntaxErrors,
        parsedAt: Date.now(),
      };
      debug(
        `parsed ${realPath} (${definition.label}, ${extraction.symbols.length} root symbols, ${extraction.references.length} references, ${syntaxErrors} errors) in ${Date.now() - started} ms`,
      );
      if (!detailed) {
        this.cache.set(outline, { mtimeMs: source.mtimeMs, size: source.bytes });
      }
      return outline;
    } catch (error) {
      return this.failure(
        realPath,
        language,
        source.bytes,
        `extraction failed: ${error instanceof Error ? error.message : 'unknown error'}`,
      );
    } finally {
      tree.delete();
    }
  }

  private failure(realPath: string, language: LanguageId, bytes: number, message: string): FileOutline {
    debug(`outline unavailable for ${realPath}: ${message}`);
    return {
      path: realPath,
      language,
      symbols: [],
      references: [],
      bytes,
      lines: 0,
      error: message,
      syntaxErrors: 0,
      parsedAt: Date.now(),
    };
  }
}
