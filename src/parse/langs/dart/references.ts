/**
 * Dart references: imports/parts, supertypes and the types used by members,
 * parameters, returns and constructors.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectDartReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;
  for (const node of ast.kids(context.tree.rootNode)) {
    visit(ast, node, set, language);
  }
  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

function visit(ast: Ast, node: SyntaxNode, set: ReferenceSet, language: ExtractContext['language']): void {
  switch (node.type) {
    case 'import_or_export':
      collectImport(ast, node, set);
      return;
    case 'part_directive':
      collectPart(ast, node, set);
      return;
    case 'class_definition':
    case 'mixin_declaration':
    case 'extension_declaration': {
      const superclass = ast.child(node, 'superclass');
      if (superclass !== undefined) {
        set.addTypeNode(ast, superclass, 'extends', ast.lineOf(superclass), language);
      }
      const interfaces = ast.child(node, 'interfaces');
      if (interfaces !== undefined) {
        for (const child of ast.kids(interfaces)) {
          set.addTypeNode(ast, child, 'implements', ast.lineOf(child), language);
        }
      }
      const mixins = ast.child(node, 'mixins');
      if (mixins !== undefined) {
        for (const child of ast.kids(mixins)) {
          set.addTypeNode(ast, child, 'implements', ast.lineOf(child), language);
        }
      }
      const target = ast.field(node, 'class');
      if (target !== undefined) {
        set.addTypeNode(ast, target, 'extends', ast.lineOf(target), language);
      }
      break;
    }
    case 'declaration': {
      const typeNode = ast.childMatching(
        node,
        (type) => type === 'type_identifier' || type === 'void_type' || type === 'dynamic_type',
      );
      if (typeNode !== undefined) {
        set.addTypeNode(ast, typeNode, 'field', ast.lineOf(typeNode), language);
      }
      break;
    }
    case 'method_signature':
    case 'function_signature': {
      collectSignature(ast, node, set, language);
      break;
    }
    case 'type_alias': {
      for (const typeNode of ast.kids(node)) {
        if (typeNode.type === 'function_type' || typeNode.type === 'type_identifier') {
          set.addTypeNode(ast, typeNode, 'type', ast.lineOf(typeNode), language);
        }
      }
      break;
    }
    case 'call_expression': {
      const fn = ast.field(node, 'function');
      if (fn !== undefined && /^[A-Z]/u.test(fn.text)) {
        set.add({ kind: 'new', name: fn.text, line: ast.lineOf(node) });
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

function collectImport(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const uri = findUri(ast, node);
  const source = stringValue(ast, uri);
  if (source === undefined) {
    return;
  }
  set.add({
    kind: 'import',
    name: moduleName(source),
    source,
    line: ast.lineOf(node),
    ...(source.startsWith('dart:') ? { external: true } : {}),
  });
}

/** The URI sits under import_specification; walk down to it. */
function findUri(ast: Ast, node: SyntaxNode): SyntaxNode | undefined {
  for (const child of ast.kids(node)) {
    if (child.type === 'configurable_uri' || child.type === 'uri') {
      return child;
    }
    const nested = findUri(ast, child);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function collectPart(ast: Ast, node: SyntaxNode, set: ReferenceSet): void {
  const source = stringValue(ast, ast.child(node, 'uri'));
  if (source === undefined) {
    return;
  }
  set.add({ kind: 'import', name: moduleName(source), source, line: ast.lineOf(node) });
}

function collectSignature(
  ast: Ast,
  node: SyntaxNode,
  set: ReferenceSet,
  language: ExtractContext['language'],
): void {
  const signature =
    node.type === 'method_signature'
      ? ast.childMatching(node, (type) => type === 'function_signature' || type === 'getter_signature' || type === 'setter_signature') ??
        node
      : node;
  const returnType = ast.childMatching(
    signature,
    (type) => type === 'type_identifier' || type === 'void_type' || type === 'dynamic_type',
  );
  if (returnType !== undefined) {
    set.addTypeNode(ast, returnType, 'return', ast.lineOf(returnType), language);
  }
  const parameters = ast.child(signature, 'formal_parameter_list');
  for (const param of ast.kids(parameters)) {
    if (param.type !== 'formal_parameter') {
      continue;
    }
    const typeNode = ast.childMatching(
      param,
      (type) => type === 'type_identifier' || type === 'void_type' || type === 'dynamic_type',
    );
    if (typeNode !== undefined) {
      set.addTypeNode(ast, typeNode, 'param', ast.lineOf(param), language);
    }
  }
}

function stringValue(ast: Ast, node: SyntaxNode | undefined): string | undefined {
  if (node === undefined) {
    return undefined;
  }
  const literal = node.type === 'string_literal' ? node : findDescendant(ast, node, 'string_literal');
  const raw = ast.text(literal).trim();
  const match = /^['"](.*)['"]$/su.exec(raw);
  return match?.[1];
}

function findDescendant(ast: Ast, node: SyntaxNode, type: string): SyntaxNode | undefined {
  for (const child of ast.kids(node)) {
    if (child.type === type) {
      return child;
    }
    const nested = findDescendant(ast, child, type);
    if (nested !== undefined) {
      return nested;
    }
  }
  return undefined;
}

function moduleName(source: string): string {
  const base = source.split('/').pop() ?? source;
  return base.replace(/\.dart$/u, '');
}
