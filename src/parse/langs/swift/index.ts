/**
 * Swift extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectSwiftReferences } from './references.js';
import { collectSwiftSymbols } from './symbols.js';

export function extractSwift(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectSwiftSymbols(ast, context.tree.rootNode),
    references: collectSwiftReferences(ast, context),
  };
}
