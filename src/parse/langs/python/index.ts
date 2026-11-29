/**
 * Python extractor entry point.
 */

import { Ast } from '../../ast.js';
import type { ExtractContext, ExtractionResult } from '../../extract.js';
import { collectPythonReferences } from './references.js';
import { collectPythonSymbols } from './symbols.js';

export function extractPython(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collectPythonSymbols(ast, context.tree.rootNode),
    references: collectPythonReferences(ast, context),
  };
}
