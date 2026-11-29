import path from 'node:path';

import type { FileOutline, LanguageId, SymbolNode } from '../src/model/outline.js';
import { LIMITS } from '../src/config.js';
import { OutlineCache } from '../src/parse/cache.js';
import { GrammarLoader } from '../src/parse/loader.js';
import { OutlineService } from '../src/parse/parse-file.js';
import { ProjectIndex, resolveFileReferences } from '../src/refs/project-index/index.js';
import type { ToolContext } from '../src/tools/context.js';
import { createRootSet } from '../src/util/paths.js';

export const FIXTURES = path.join(import.meta.dir, 'fixtures');

/** Build a complete tool context rooted at one fixture project. */
export function toolContextFor(relativeRoot: string): ToolContext {
  const roots = createRootSet([path.join(FIXTURES, relativeRoot)]);
  const loader = new GrammarLoader();
  const cache = new OutlineCache();
  const service = new OutlineService(loader, cache);
  return {
    roots,
    loader,
    cache,
    service,
    maxFileBytes: LIMITS.maxFileBytes,
    outputBudget: LIMITS.defaultOutlineChars,
  };
}

/** Parse one fixture file through the real pipeline. */
export async function outlineFile(relative: string): Promise<FileOutline> {
  const provider = new OutlineService(new GrammarLoader(), new OutlineCache());
  return provider.outline(path.join(FIXTURES, relative), languageOf(relative));
}

export function languageOf(relative: string): LanguageId {
  if (relative.endsWith('.java')) {
    return 'java';
  }
  if (relative.endsWith('.kt')) {
    return 'kotlin';
  }
  if (relative.endsWith('.py')) {
    return 'python';
  }
  if (relative.endsWith('.tsx')) {
    return 'tsx';
  }
  return 'typescript';
}

/** Resolve every reference of a fixture file against its fixture root. */
export function resolvedReferences(
  outline: FileOutline,
  relativeRoot: string,
): ReturnType<typeof resolveFileReferences> {
  const root = path.join(FIXTURES, relativeRoot);
  const index = ProjectIndex.build(root);
  return resolveFileReferences(
    outline.references,
    outline.path,
    outline.language,
    root,
    index,
    declaredNames(outline.symbols),
  );
}

export function declaredNames(symbols: readonly SymbolNode[]): Set<string> {
  const names = new Set<string>();
  const visit = (nodes: readonly SymbolNode[]): void => {
    for (const node of nodes) {
      names.add(node.name);
      if (node.children !== undefined) {
        visit(node.children);
      }
    }
  };
  visit(symbols);
  return names;
}

/** Flatten a symbol tree to `kind name` rows, for order-sensitive assertions. */
export function rows(symbols: readonly SymbolNode[]): string[] {
  const out: string[] = [];
  const visit = (nodes: readonly SymbolNode[]): void => {
    for (const node of nodes) {
      out.push(`${node.kind} ${node.name}`);
      if (node.children !== undefined) {
        visit(node.children);
      }
    }
  };
  visit(symbols);
  return out;
}
