/**
 * Rust references: `use` paths, type positions, impl targets and constructed
 * values. External crates stay external; `crate::`/`self::`/`super::` paths are
 * left for the resolver.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, lastSegment } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectRustReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;
  for (const node of ast.kids(context.tree.rootNode)) {
    visit(ast, node, set, language);
  }
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function visit(ast: Ast, node: SyntaxNode, set: ReferenceSet, language: ExtractContext['language']): void {
  switch (node.type) {
    case 'use_declaration':
      collectUse(ast, node, set);
      return;
    case 'struct_item':
    case 'union_item': {
      const body = ast.field(node, 'body') ?? ast.child(node, 'field_declaration_list');
      for (const field of ast.kids(body)) {
        if (field.type === 'field_declaration') {
          set.addTypeNode(ast, ast.field(field, 'type'), 'field', ast.lineOf(field), language);
        }
      }
      break;
    }
    case 'enum_item': {
      const body = ast.field(node, 'body');
      for (const variant of ast.kids(body)) {
        for (const child of ast.kids(variant)) {
          if (child.type === 'field_declaration') {
            set.addTypeNode(ast, ast.field(child, 'type'), 'field', ast.lineOf(child), language);
          }
        }
      }
      break;
    }
    case 'trait_item': {
      const body = ast.field(node, 'body');
      for (const member of ast.kids(body)) {
        if (member.type === 'function_signature_item' || member.type === 'function_item') {
          collectSignature(ast, member, set, language);
        }
      }
      break;
    }
    case 'impl_item': {
      const traitNode = ast.field(node, 'trait');
      if (traitNode !== undefined) {
        set.addTypeNode(ast, traitNode, 'implements', ast.lineOf(traitNode), language);
      }
      set.addTypeNode(ast, ast.field(node, 'type'), 'type', ast.lineOf(node), language);
      for (const member of ast.kids(ast.field(node, 'body'))) {
        if (member.type === 'function_item') {
          collectSignature(ast, member, set, language);
        }
      }
      break;
    }
    case 'function_item':
    case 'function_signature_item':
      collectSignature(ast, node, set, language);
      break;
    case 'type_item':
      set.addTypeNode(ast, ast.field(node, 'type'), 'type', ast.lineOf(node), language);
      break;
    case 'const_item':
    case 'static_item':
      set.addTypeNode(ast, ast.field(node, 'type'), 'type', ast.lineOf(node), language);
      break;
    case 'call_expression': {
      const fn = ast.field(node, 'function');
      if (fn !== undefined) {
        if (fn.type === 'identifier') {
          set.add({ kind: 'call', name: fn.text, line: ast.lineOf(node) });
        } else if (fn.type === 'scoped_identifier') {
          const name = lastSegment(fn.text);
          if (name.length > 0) {
            set.add({ kind: 'call', name, line: ast.lineOf(node) });
          }
        } else if (fn.type === 'field_expression') {
          const field = ast.field(fn, 'field');
          if (field !== undefined) {
            set.add({ kind: 'call', name: field.text, line: ast.lineOf(node) });
          }
        }
      }
      break;
    }
    case 'struct_expression': {
      const name = ast.field(node, 'name');
      if (name !== undefined) {
        set.add({ kind: 'new', name: lastSegment(name.text), line: ast.lineOf(node) });
      }
      break;
    }
    case 'call_expression': {
      const fn = ast.field(node, 'function');
      if (fn !== undefined && fn.type === 'scoped_identifier') {
        const parts = fn.text.split('::');
        const last = parts[parts.length - 1];
        if (parts.length >= 2 && (last === 'new' || last === 'default')) {
          set.add({ kind: 'new', name: parts[parts.length - 2] ?? '', line: ast.lineOf(node) });
        }
      }
      break;
    }
    default:
      break;
  }
  for (const child of ast.kids(node)) {
    visit(ast, child, set, language);
  }
}

function collectUse(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const argument = ast.field(node, 'argument');
  if (argument === undefined) {
    return;
  }
  const source = argument.text.replace(/\s+/gu, '');
  for (const name of flatUseNames(ast, argument)) {
    set.add({ kind: 'import', name, source, line: ast.lineOf(node) });
  }
}

function flatUseNames(ast: Ast, node: SyntaxNode): string[] {
  if (node.type === 'use_list') {
    const names: string[] = [];
    for (const child of ast.kids(node)) {
      names.push(...flatUseNames(ast, child));
    }
    return names;
  }
  if (node.type === 'use_as_clause') {
    const alias = ast.field(node, 'alias');
    return alias === undefined ? [] : [alias.text];
  }
  const name = lastSegment(node.text);
  return name.length > 0 ? [name] : [];
}

function collectSignature(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  for (const param of ast.kids(ast.field(node, 'parameters'))) {
    if (param.type === 'parameter') {
      set.addTypeNode(ast, ast.field(param, 'type'), 'param', ast.lineOf(param), language);
    }
  }
  set.addTypeNode(ast, ast.field(node, 'return_type'), 'return', ast.lineOf(node), language);
}
