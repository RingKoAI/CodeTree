/**
 * Rust extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectRustReferences } from './references.js';
import { collectRustSymbols } from './symbols.js';

export function extractRust(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectRustSymbols(ast, context.tree.rootNode),
    references: collectRustReferences(ast, context),
  };
}
