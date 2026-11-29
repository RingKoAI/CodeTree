/**
 * Kotlin extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectKotlinReferences } from './references.js';
import { collectKotlinSymbols } from './symbols.js';

export function extractKotlin(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectKotlinSymbols(ast, context.tree.rootNode),
    references: collectKotlinReferences(ast, context),
  };
}
