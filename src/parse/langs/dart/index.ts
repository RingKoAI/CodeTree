/**
 * Dart extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectDartReferences } from './references.js';
import { collectDartSymbols } from './symbols.js';

export function extractDart(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectDartSymbols(ast, context.tree.rootNode),
    references: collectDartReferences(ast, context),
  };
}
