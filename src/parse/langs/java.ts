/**
 * Java outline extractor.
 *
 * One recursive pass over type bodies produces the symbol tree; a second pass
 * collects the types the file depends on. Java semantics depend on modifiers, so
 * they stay verbatim in the signature and normalised in `visibility`.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../config.js';
import type { Reference, SymbolKind, SymbolNode } from '../../model/outline.js';
import { Ast } from '../ast.js';
import { ReferenceSet, lastSegment } from '../reference-set.js';
import type { ExtractContext, ExtractionResult } from '../extract.js';

const COMMENT_TYPES = new Set(['block_comment', 'line_comment']);

const TYPE_KINDS: Record<string, SymbolKind> = {
  class_declaration: 'class',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  record_declaration: 'record',
  annotation_type_declaration: 'annotation',
};

const BODY_TYPES = ['class_body', 'interface_body', 'enum_body', 'annotation_type_body', 'record_body'];

export function extractJava(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  const symbols: SymbolNode[] = [];
  for (const child of ast.kids(context.tree.rootNode)) {
    const symbol = buildType(ast, child);
    if (symbol !== undefined) {
      symbols.push(symbol);
    }
    if (symbols.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return { symbols, references: collectReferences(ast, context) };
}

function buildType(ast: Ast, node: SyntaxNode): SymbolNode | undefined {
  const kind = TYPE_KINDS[node.type];
  if (kind === undefined) {
    return undefined;
  }
  const body = ast.field(node, 'body') ?? ast.child(node, ...BODY_TYPES);
  const children = body === undefined ? [] : buildMembers(ast, body);
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature:
      kind === 'enum'
        ? ast.signature(node, { body }).replace(/\benum\s+/u, '')
        : ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol);
}

function buildMembers(ast: Ast, body: SyntaxNode): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(body)) {
    for (const symbol of buildMember(ast, child)) {
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        return out;
      }
      out.push(symbol);
    }
  }
  return out;
}

function buildMember(ast: Ast, node: SyntaxNode): SymbolNode[] {
  const type = buildType(ast, node);
  if (type !== undefined) {
    return [type];
  }
  switch (node.type) {
    case 'field_declaration':
      return buildFields(ast, node, false);
    case 'constant_declaration':
      return buildFields(ast, node, true);
    case 'method_declaration':
    case 'annotation_type_element_declaration':
      return [buildCallable(ast, node, 'method')];
    case 'constructor_declaration':
      return [buildCallable(ast, node, 'constructor')];
    case 'enum_constant':
      return [buildEnumConstant(ast, node)];
    case 'enum_body_declarations':
      return buildMembers(ast, node);
    default:
      return [];
  }
}

function buildFields(ast: Ast, node: SyntaxNode, forceConstant: boolean): SymbolNode[] {
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const type = ast.text(ast.field(node, 'type')).replace(/\s+/gu, ' ').trim();
  const isConstant = forceConstant || (/\bfinal\b/u.test(modifiers) && /\bstatic\b/u.test(modifiers));
  const out: SymbolNode[] = [];
  for (const declarator of ast.kids(node)) {
    if (declarator.type !== 'variable_declarator') {
      continue;
    }
    const name = ast.nameOf(ast.field(declarator, 'name'), 'field');
    const signature = [modifiers, type, name].filter((part) => part.length > 0).join(' ');
    const symbol: SymbolNode = {
      kind: isConstant ? 'constant' : 'field',
      name,
      signature,
      ...ast.rangeOf(node),
      ...(visibility === undefined ? {} : { visibility }),
      ...(ast.isPublic(modifiers) ? { exported: true } : {}),
    };
    out.push(withDoc(ast, node, symbol));
  }
  return out;
}

function buildCallable(ast: Ast, node: SyntaxNode, kind: 'method' | 'constructor'): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'block', 'constructor_body');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol);
}

function buildEnumConstant(ast: Ast, node: SyntaxNode): SymbolNode {
  const symbol: SymbolNode = {
    kind: 'constant',
    name: ast.nameOf(ast.field(node, 'name'), 'constant'),
    signature: ast.signature(node),
    ...ast.rangeOf(node),
  };
  return withDoc(ast, node, symbol);
}

function withDoc(ast: Ast, node: SyntaxNode, symbol: SymbolNode): SymbolNode {
  const doc = ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}

/**
 * Collect every type a Java file depends on.
 *
 * Imports keep their fully qualified name so the resolver can map
 * `com.acme.repo.OrderRepo` to its source file; inheritance, field, parameter,
 * return, local-variable and construction positions cover types used without an
 * import (same package, nested types).
 */
function collectReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet();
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
    if (params === undefined) {
      return;
    }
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

  return set.finish(LIMITS.maxReferences);
}
