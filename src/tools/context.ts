/**
 * Shared dependencies handed to every tool handler.
 */

import type { OutlineCache } from '../parse/cache.js';
import type { GrammarLoader } from '../parse/loader.js';
import type { OutlineService } from '../parse/parse-file.js';
import type { RootSet } from '../util/paths.js';

export interface ToolContext {
  roots: RootSet;
  loader: GrammarLoader;
  cache: OutlineCache;
  service: OutlineService;
  maxFileBytes: number;
  /** Default character budget for one tool result, after environment overrides. */
  outputBudget: number;
}
