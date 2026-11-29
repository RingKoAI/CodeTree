/**
 * Python references: imported modules, base classes and type hints.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectPythonReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet();
  const language = context.language;

  const addImport = (node: SyntaxNode, source: string | undefined): void => {
    if (node.type === 'aliased_import') {
      const nameNode = ast.field(node, 'name');
      const alias = ast.field(node, 'alias');
      const qualified = ast.text(nameNode) || ast.text(node);
      set.add({
        kind: 'import',
        name: lastSegment(qualified),
        ...(source === undefined ? { source: qualified } : { source }),
        ...(alias === undefined ? {} : { alias: alias.text }),
        line: ast.lineOf(node),
      });
      return;
    }
    const qualified = node.type === 'wildcard_import' ? '*' : ast.text(node);
    set.add({
      kind: 'import',
      name: qualified === '*' ? '*' : lastSegment(qualified),
      ...(source === undefined ? { source: qualified } : { source }),
      line: ast.lineOf(node),
    });
  };

  const addType = (
    node: SyntaxNode | undefined,
    kind: 'extends' | 'param' | 'return' | 'type',
    line: number,
  ): void => {
    set.addTypeNode(ast, node, kind, line, language);
  };

  const visit = (node: SyntaxNode): void => {
    switch (node.type) {
      case 'import_statement': {
        for (const child of ast.kids(node)) {
          addImport(child, undefined);
        }
        return;
      }
      case 'import_from_statement': {
        const module = ast.field(node, 'module_name');
        const source = module?.text;
        for (const child of ast.kids(node)) {
          if (child.type !== 'dotted_name' && child.type !== 'aliased_import' && child.type !== 'wildcard_import') {
            continue;
          }
          if (module !== undefined && child.startIndex === module.startIndex) {
            continue;
          }
          addImport(child, source);
        }
        return;
      }
      case 'class_definition': {
        const bases = ast.field(node, 'superclasses') ?? ast.child(node, 'argument_list');
        if (bases !== undefined) {
          addType(bases, 'extends', ast.lineOf(bases));
        }
        break;
      }
      case 'typed_parameter':
      case 'typed_default_parameter': {
        addType(ast.field(node, 'type'), 'param', ast.lineOf(node));
        break;
      }
      case 'function_definition': {
        addType(ast.field(node, 'return_type'), 'return', ast.lineOf(node));
        break;
      }
      case 'assignment': {
        addType(ast.field(node, 'type'), 'type', ast.lineOf(node));
        break;
      }
      default:
        break;
    }
    for (const child of ast.kids(node)) {
      visit(child);
    }
  };
  visit(context.tree.rootNode);

  return set.finish(LIMITS.maxReferences);
}
