/**
 * Go references: imports, field/parameter/result types and embedded interfaces.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectGoReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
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
      case 'call_expression':
        collectCall(ast, node, set);
        break;
      default:
        break;
    }
  }
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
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
  const body = ast.field(node, 'body');
  if (body !== undefined) {
    collectCalls(ast, body, set);
  }
}

/** Recursively collect call sites inside a function body. */
function collectCalls(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  if (node.type === 'call_expression') {
    collectCall(ast, node, set);
  }
  for (const child of ast.kids(node)) {
    collectCalls(ast, child, set);
  }
}

function collectCall(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const fn = ast.field(node, 'function');
  if (fn === undefined) {
    return;
  }
  const name =
    fn.type === 'selector_expression'
      ? ast.field(fn, 'field')?.text
      : fn.type === 'identifier'
        ? fn.text
        : undefined;
  if (name !== undefined && name.length > 0) {
    set.add({ kind: 'call', name, line: ast.lineOf(node) });
  }
  if (
    name === 'Open' &&
    fn.type === 'selector_expression' &&
    ast.text(ast.field(fn, 'operand')).trim() === 'plugin'
  ) {
    const args = ast.field(node, 'arguments') ?? ast.child(node, 'argument_list');
    const first = args === undefined ? undefined : ast.kids(args)[0];
    const source = literalValue(first);
    if (source !== undefined) {
      set.add({
        kind: 'import',
        name: source.split('/').pop() ?? source,
        source,
        line: ast.lineOf(node),
        external: true,
        dynamic: true,
      });
    }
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
