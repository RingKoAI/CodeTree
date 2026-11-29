/**
 * Go extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectGoReferences } from './references.js';
import { collectGoSymbols } from './symbols.js';

export function extractGo(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectGoSymbols(ast, context.tree.rootNode),
    references: collectGoReferences(ast, context),
  };
}
