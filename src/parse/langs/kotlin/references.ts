/**
 * Kotlin references.
 *
 * Constructor-invoked supertypes live in `constructor_invocation` (a class) and
 * bare types in `user_type` (an interface), which is the distinction an agent
 * cares about when reading a class header.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference, ReferenceKind } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';
import { kotlinTypeOf } from './symbols.js';

export function collectKotlinReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;

  const addTypes = (
    node: SyntaxNode | undefined,
    kind: 'extends' | 'implements' | 'field' | 'param' | 'return' | 'type',
    line: number,
  ): void => {
    set.addTypeNode(ast, node, kind, line, language);
  };

  const addParameters = (node: SyntaxNode): void => {
    const params = ast.child(node, 'function_value_parameters');
    for (const param of ast.kids(params)) {
      if (param.type === 'parameter') {
        addTypes(kotlinTypeOf(ast, param), 'param', ast.lineOf(param));
      }
    }
  };

  const insideClass = (node: SyntaxNode): boolean => {
    let parent = node.parent;
    while (parent !== null) {
      if (parent.type === 'class_body') {
        return true;
      }
      parent = parent.parent;
    }
    return false;
  };

  const visit = (node: SyntaxNode): void => {
    switch (node.type) {
      case 'import_header': {
        const identifier = ast.child(node, 'identifier');
        const qualified = (identifier?.text ?? ast.text(node)).replace(/\s+/gu, ' ').trim();
        const aliasNode = ast.child(node, 'import_alias');
        const alias = aliasNode === undefined ? undefined : aliasNode.text.replace(/^as\s+/u, '').trim();
        set.add({
          kind: 'import',
          name: lastSegment(qualified),
          source: qualified,
          ...(alias === undefined || alias.length === 0 ? {} : { alias }),
          line: ast.lineOf(node),
        });
        return;
      }
      case 'class_declaration':
      case 'object_declaration': {
        for (const spec of ast.kids(node)) {
          if (spec.type !== 'delegation_specifier') {
            continue;
          }
          const kind: ReferenceKind =
            ast.child(spec, 'constructor_invocation') === undefined ? 'implements' : 'extends';
          addTypes(spec, kind, ast.lineOf(spec));
        }
        break;
      }
      case 'class_parameter': {
        addTypes(kotlinTypeOf(ast, node), 'param', ast.lineOf(node));
        break;
      }
      case 'function_declaration': {
        addParameters(node);
        const returnType = kotlinTypeOf(ast, node);
        if (returnType !== undefined) {
          addTypes(returnType, 'return', ast.lineOf(returnType));
        }
        break;
      }
      case 'property_declaration': {
        const variable = ast.child(node, 'variable_declaration');
        const type = kotlinTypeOf(ast, variable) ?? kotlinTypeOf(ast, node);
        addTypes(type, insideClass(node) ? 'field' : 'type', ast.lineOf(node));
        break;
      }
      case 'call_expression': {
        const callee = ast.kids(node)[0];
        const name = callee === undefined ? '' : lastSimpleIdentifier(callee);
        if (name.length > 0) {
          set.add({ kind: 'call', name, line: ast.lineOf(node) });
        }
        if (name === 'forName' && /\bClass\s*\.\s*forName/u.test(node.text)) {
          const literal = firstStringLiteral(ast, node);
          const source = literalValue(literal);
          if (source !== undefined) {
            set.add({
              kind: 'import',
              name: lastSegment(source),
              source,
              line: ast.lineOf(node),
              dynamic: true,
            });
          }
        }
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

  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function lastSimpleIdentifier(node: SyntaxNode): string {
  if (node.type === 'simple_identifier') {
    return node.text;
  }
  let last = '';
  for (const child of node.namedChildren) {
    if (child !== null) {
      const name = lastSimpleIdentifier(child);
      if (name.length > 0) {
        last = name;
      }
    }
  }
  return last;
}

function firstStringLiteral(ast: Ast, node: SyntaxNode): SyntaxNode | undefined {
  if (node.type === 'string_literal') {
    return node;
  }
  for (const child of ast.kids(node)) {
    const found = firstStringLiteral(ast, child);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}
