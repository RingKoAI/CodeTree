/**
 * C++ extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectCppReferences } from './references.js';
import { collectCppSymbols } from './symbols.js';

export function extractCpp(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectCppSymbols(ast, context.tree.rootNode),
    references: collectCppReferences(ast, context),
  };
}
