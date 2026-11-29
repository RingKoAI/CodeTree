/**
 * Java extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectJavaReferences } from './references.js';
import { collectJavaSymbols } from './symbols.js';

export function extractJava(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectJavaSymbols(ast, context.tree.rootNode),
    references: collectJavaReferences(ast, context),
  };
}
