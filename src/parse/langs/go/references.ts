/**
 * Go references: imports, field/parameter/result types and embedded interfaces.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectGoReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet();
  const language = context.language;

  for (const node of ast.kids(context.tree.rootNode)) {
    switch (node.type) {
      case 'import_declaration':
        collectImports(ast, node, set);
        break;
      case 'type_declaration':
        for (const spec of ast.kids(node)) {
          if (spec.type === 'type_spec') {
            collectTypeSpec(ast, spec, set, language);
          }
        }
        break;
      case 'function_declaration':
      case 'method_declaration':
        collectFunction(ast, node, set, language);
        break;
      case 'const_declaration':
      case 'var_declaration':
        for (const spec of ast.kids(node)) {
          set.addTypeNode(ast, ast.field(spec, 'type'), 'type', ast.lineOf(spec), language);
        }
        break;
      default:
        break;
    }
  }
  return set.finish(LIMITS.maxReferences);
}

function collectImports(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const specs: SyntaxNode[] = [];
  const list = ast.child(node, 'import_spec_list');
  if (list !== undefined) {
    specs.push(...ast.kids(list));
  } else {
    specs.push(...ast.kids(node).filter((child) => child.type === 'import_spec'));
  }
  for (const spec of specs) {
    if (spec.type !== 'import_spec') {
      continue;
    }
    const raw = ast.text(ast.field(spec, 'path')).replace(/^["`]/u, '').replace(/["`]$/u, '');
    if (raw.length === 0) {
      continue;
    }
    const aliasNode = ast.field(spec, 'name');
    set.add({
      kind: 'import',
      name: aliasNode === undefined ? lastSegment(raw) : aliasNode.text,
      source: raw,
      ...(aliasNode === undefined ? {} : { alias: aliasNode.text }),
      line: ast.lineOf(spec),
    });
  }
}

function collectTypeSpec(
  ast: Ast,
  spec: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const typeNode = ast.field(spec, 'type');
  if (typeNode === undefined) {
    return;
  }
  if (typeNode.type === 'struct_type') {
    const body = ast.field(typeNode, 'body') ?? ast.child(typeNode, 'field_declaration_list');
    for (const field of ast.kids(body)) {
      if (field.type !== 'field_declaration') {
        continue;
      }
      const fieldType = ast.field(field, 'type');
      if (fieldType === undefined) {
        continue;
      }
      set.addTypeNode(
        ast,
        fieldType,
        ast.kids(field).some((child) => child.type === 'field_identifier') ? 'field' : 'type',
        ast.lineOf(field),
        language,
      );
    }
    return;
  }
  if (typeNode.type === 'interface_type') {
    const body = ast.field(typeNode, 'body') ?? ast.child(typeNode, 'method_spec_list');
    for (const member of ast.kids(body)) {
      if (member.type === 'method_spec') {
        collectSignatureTypes(ast, member, set, language);
      } else {
        set.addTypeNode(ast, member, 'extends', ast.lineOf(member), language);
      }
    }
    return;
  }
  set.addTypeNode(ast, typeNode, 'type', ast.lineOf(typeNode), language);
}

function collectFunction(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  collectSignatureTypes(ast, node, set, language);
  const receiver = ast.field(node, 'receiver');
  const parameter = ast.child(receiver, 'parameter_declaration');
  if (parameter !== undefined) {
    set.addTypeNode(ast, ast.field(parameter, 'type'), 'type', ast.lineOf(parameter), language);
  }
}

function collectSignatureTypes(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const parameters = ast.field(node, 'parameters');
  for (const param of ast.kids(parameters)) {
    if (param.type !== 'parameter_declaration') {
      continue;
    }
    const typeNode = ast.field(param, 'type');
    if (typeNode !== undefined) {
      set.addTypeNode(ast, typeNode, 'param', ast.lineOf(param), language);
    }
  }
  const result = ast.field(node, 'result');
  for (const param of ast.kids(result)) {
    if (param.type !== 'parameter_declaration') {
      continue;
    }
    const typeNode = ast.field(param, 'type');
    if (typeNode !== undefined) {
      set.addTypeNode(ast, typeNode, 'return', ast.lineOf(param), language);
    }
  }
}
