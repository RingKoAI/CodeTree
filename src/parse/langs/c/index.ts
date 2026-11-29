/**
 * C extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectCReferences } from './references.js';
import { collectCSymbols } from './symbols.js';

export function extractC(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectCSymbols(ast, context.tree.rootNode),
    references: collectCReferences(ast, context),
  };
}
