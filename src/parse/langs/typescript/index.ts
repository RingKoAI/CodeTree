/**
 * TypeScript / TSX / JavaScript extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectTypescriptReferences } from './references.js';
import { collectTypescriptSymbols } from './symbols.js';

export function extractTypescript(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectTypescriptSymbols(ast, context.tree.rootNode),
    references: collectTypescriptReferences(ast, context),
  };
}
