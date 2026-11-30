/**
 * Java references.
 *
 * Imports keep their fully qualified name so the resolver can map
 * `com.acme.repo.OrderRepo` to its source file; inheritance, field, parameter,
 * return, local-variable and construction positions cover types used without an
 * import (same package, nested types).
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectJavaReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;

  const addType = (
    node: SyntaxNode | undefined,
    kind: 'extends' | 'implements' | 'field' | 'param' | 'return' | 'type' | 'new',
    line: number,
  ): void => {
    set.addTypeNode(ast, node, kind, line, language);
  };

  const addParameters = (node: SyntaxNode): void => {
    const params = ast.field(node, 'parameters') ?? ast.child(node, 'formal_parameters');
    for (const param of ast.kids(params)) {
      if (param.type === 'formal_parameter' || param.type === 'spread_parameter') {
        addType(ast.field(param, 'type'), 'param', ast.lineOf(param));
      }
    }
  };

  const visit = (node: SyntaxNode): void => {
    switch (node.type) {
      case 'import_declaration': {
        const raw = ast.text(node).replace(/^import\s+/u, '').replace(/;\s*$/u, '').trim();
        const isStatic = /^static\s+/u.test(raw);
        const qualified = raw.replace(/^static\s+/u, '').trim();
        if (isStatic) {
          const parts = qualified.split('.');
          const member = parts.pop() ?? qualified;
          set.add({ kind: 'import', name: member, source: parts.join('.'), line: ast.lineOf(node) });
        } else {
          set.add({ kind: 'import', name: lastSegment(qualified), source: qualified, line: ast.lineOf(node) });
        }
        return;
      }
      case 'class_declaration':
      case 'enum_declaration': {
        const superclass = ast.field(node, 'superclass');
        if (superclass !== undefined) {
          addType(superclass, 'extends', ast.lineOf(superclass));
        }
        const interfaces = ast.field(node, 'interfaces') ?? ast.child(node, 'super_interfaces');
        if (interfaces !== undefined) {
          addType(interfaces, 'implements', ast.lineOf(interfaces));
        }
        break;
      }
      case 'interface_declaration': {
        const extended = ast.field(node, 'extends_interfaces') ?? ast.child(node, 'extends_interfaces');
        if (extended !== undefined) {
          addType(extended, 'extends', ast.lineOf(extended));
        }
        break;
      }
      case 'record_declaration': {
        addParameters(node);
        break;
      }
      case 'field_declaration':
      case 'constant_declaration': {
        addType(ast.field(node, 'type'), 'field', ast.lineOf(node));
        break;
      }
      case 'method_declaration':
      case 'annotation_type_element_declaration': {
        addType(ast.field(node, 'type'), 'return', ast.lineOf(node));
        addParameters(node);
        break;
      }
      case 'constructor_declaration': {
        addParameters(node);
        break;
      }
      case 'local_variable_declaration': {
        addType(ast.field(node, 'type'), 'type', ast.lineOf(node));
        break;
      }
      case 'object_creation_expression': {
        addType(ast.field(node, 'type'), 'new', ast.lineOf(node));
        break;
      }
      case 'method_invocation': {
        const nameNode = ast.field(node, 'name');
        const name = nameNode?.text;
        if (name !== undefined && name.length > 0) {
          set.add({ kind: 'call', name, line: ast.lineOf(node) });
        }
        if (name === 'forName') {
          const objectText = ast.text(ast.field(node, 'object')).trim();
          if (objectText === 'Class' || objectText.endsWith('.Class')) {
            const args = ast.field(node, 'arguments') ?? ast.child(node, 'argument_list');
            const first = args === undefined ? undefined : ast.kids(args)[0];
            const source = literalValue(first);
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
        }
        break;
      }
      case 'catch_formal_parameter': {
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

  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}
