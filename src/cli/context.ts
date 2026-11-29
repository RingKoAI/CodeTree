/**
 * CLI context construction and default root selection.
 */

import path from 'node:path';

import { LIMITS } from '../config.js';
import { OutlineCache } from '../parse/cache.js';
import { GrammarLoader } from '../parse/loader.js';
import { OutlineService } from '../parse/parse-file.js';
import type { ToolContext } from '../tools/context.js';
import { createRootSet, isWithin } from '../util/paths.js';
import type { Options } from './options.js';

export function createContext(options: Options): ToolContext {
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

/** Use the working directory when the target is inside it, so paths stay relative to the project. */
export function defaultRootFor(target: string): string {
  const absolute = path.resolve(process.cwd(), target);
  if (isWithin(process.cwd(), absolute)) {
    return process.cwd();
  }
  const looksLikeFile = /\.[A-Za-z0-9]+$/u.test(path.basename(absolute));
  return looksLikeFile ? path.dirname(absolute) : absolute;
}
