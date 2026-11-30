/**
 * Extraction contract shared by the language extractors.
 *
 * An extractor turns one parsed tree into the two things the rest of the system
 * consumes: the symbol tree and the reference list.
 */

import type { Node as SyntaxNode, Tree } from 'web-tree-sitter';

import type { LanguageId, ReferenceList, SymbolNode } from '../model/outline.js';

export interface ExtractContext {
  source: string;
  tree: Tree;
  language: LanguageId;
  /** Keep every reference occurrence instead of one strongest row per name. */
  detailed?: boolean;
}

export interface ExtractionResult {
  symbols: SymbolNode[];
  references: ReferenceList;
}

/** Language-specific symbol and reference extraction entry point. */
export type Extractor = (context: ExtractContext) => ExtractionResult;

/** Count real tree-sitter ERROR nodes; MISSING recovery nodes are ignored. */
export function countErrorNodes(root: SyntaxNode): number {
  let errors = 0;
  const stack: SyntaxNode[] = [root];
  while (stack.length > 0) {
    const node = stack.pop();
    if (node === undefined) {
      break;
    }
    if (node.type === 'ERROR') {
      errors += 1;
    }
    for (const child of node.namedChildren) {
      if (child !== null) {
        stack.push(child);
      }
    }
  }
  return errors;
}
