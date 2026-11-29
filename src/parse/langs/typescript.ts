/**
 * TypeScript / TSX / JavaScript outline extractor.
 *
 * The three grammars share declaration shapes, so one extractor serves all of
 * them; constructs the JavaScript grammar cannot produce simply never appear.
 * An outline describes the public shape of a file, so statements and expressions
 * are never traversed for symbols.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../config.js';
import type { Reference, ReferenceKind, SymbolKind, SymbolNode } from '../../model/outline.js';
import { normalizeSignature, truncate } from '../../util/text.js';
import { Ast } from '../ast.js';
import { ReferenceSet, builtinTypes, lastSegment, literalValue } from '../reference-set.js';
import type { ExtractContext, ExtractionResult } from '../extract.js';

interface WalkContext {
  container: 'module' | 'class' | 'interface' | 'namespace';
  exported: boolean;
}

const COMMENT_TYPES = new Set(['comment', 'line_comment', 'block_comment']);

export function extractTypescript(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  const symbols: SymbolNode[] = [];
  collect(ast, context.tree.rootNode, { container: 'module', exported: false }, symbols);
  return {
    symbols: truncateSymbols(symbols),
    references: collectReferences(ast, context),
  };
}

function collect(ast: Ast, parent: SyntaxNode, walk: WalkContext, out: SymbolNode[]): void {
  for (const child of ast.kids(parent)) {
    if (child.type === 'comment') {
      continue;
    }
    if (child.type === 'export_statement') {
      const declaration = ast.field(child, 'declaration');
      if (declaration === undefined) {
        continue;
      }
      const doc =
        ast.docBefore(child, COMMENT_TYPES, LIMITS.maxDocChars) ??
        ast.docBefore(declaration, COMMENT_TYPES, LIMITS.maxDocChars);
      declare(ast, declaration, { ...walk, exported: true }, out, doc);
      continue;
    }
    declare(ast, child, walk, out, undefined);
  }
}

function declare(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  out: SymbolNode[],
  docOverride: string | undefined,
): void {
  switch (node.type) {
    case 'class_declaration':
    case 'abstract_class_declaration':
      out.push(buildClass(ast, node, walk, docOverride));
      return;
    case 'interface_declaration':
      out.push(buildInterface(ast, node, walk, docOverride));
      return;
    case 'type_alias_declaration':
      out.push(buildTypeAlias(ast, node, walk, docOverride));
      return;
    case 'enum_declaration':
      out.push(buildEnum(ast, node, walk, docOverride));
      return;
    case 'function_declaration':
    case 'generator_function_declaration':
      out.push(buildFunction(ast, node, walk, docOverride));
      return;
    case 'lexical_declaration':
    case 'variable_declaration':
      out.push(...buildVariables(ast, node, walk, docOverride));
      return;
    case 'method_definition':
      out.push(buildMethod(ast, node, walk, docOverride));
      return;
    case 'public_field_definition':
    case 'field_definition':
      out.push(buildField(ast, node, walk, docOverride));
      return;
    case 'property_signature':
      out.push(buildSignatureMember(ast, node, walk, docOverride, 'property'));
      return;
    case 'method_signature':
      out.push(buildSignatureMember(ast, node, walk, docOverride, 'method'));
      return;
    case 'internal_module':
    case 'module':
    case 'ambient_declaration':
      out.push(buildNamespace(ast, node, walk, docOverride));
      return;
    default:
      return;
  }
}

function buildClass(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'class_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'class', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: 'class',
    name: ast.nameOf(ast.field(node, 'name'), 'class'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildInterface(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body =
    ast.field(node, 'body') ?? ast.child(node, 'object_type') ?? ast.child(node, 'interface_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'interface', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: 'interface',
    name: ast.nameOf(ast.field(node, 'name'), 'interface'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildMethod(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body');
  const name = ast.nameOf(ast.field(node, 'name'), 'method');
  const signature = ast.signature(node, { body });
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: methodKind(name, signature),
    name,
    signature,
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(visibility === 'public' ? { exported: true } : {}),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function methodKind(name: string, signature: string): SymbolKind {
  if (name === 'constructor') {
    return 'constructor';
  }
  if (/(?:^|\s)get\s+[\w$#[]/u.test(` ${signature}`)) {
    return 'getter';
  }
  if (/(?:^|\s)set\s+[\w$#[]/u.test(` ${signature}`)) {
    return 'setter';
  }
  return 'method';
}

function buildField(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'name'), 'field');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: 'field',
    name,
    signature: ast.signature(node),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildSignatureMember(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
  kind: 'property' | 'method',
): SymbolNode {
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.field(node, 'name'), kind),
    signature: ast.signature(node),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildFunction(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body');
  const symbol: SymbolNode = {
    kind: 'function',
    name: ast.nameOf(ast.field(node, 'name'), 'function'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildEnum(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'enum_body');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    for (const member of ast.kids(body)) {
      if (member.type !== 'enum_assignment' && member.type !== 'property_identifier') {
        continue;
      }
      const nameNode = member.type === 'enum_assignment' ? ast.field(member, 'name') : member;
      children.push({
        kind: 'constant',
        name: ast.nameOf(nameNode, 'member'),
        signature: ast.signature(member),
        ...ast.rangeOf(member),
      });
      if (children.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
    }
  }
  const symbol: SymbolNode = {
    kind: 'enum',
    name: ast.nameOf(ast.field(node, 'name'), 'enum'),
    signature: ast.signature(node, { body }).replace(/^enum\s+/u, ''),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildNamespace(ast: Ast, node: SyntaxNode, walk: WalkContext, docOverride: string | undefined): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'statement_block');
  const children: SymbolNode[] = [];
  if (body !== undefined) {
    collect(ast, body, { container: 'namespace', exported: false }, children);
  }
  const symbol: SymbolNode = {
    kind: node.type === 'ambient_declaration' ? 'module' : 'namespace',
    name: ast.nameOf(ast.field(node, 'name') ?? ast.field(node, 'source'), 'namespace'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildTypeAlias(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  const symbol: SymbolNode = {
    kind: 'type',
    name: ast.nameOf(ast.field(node, 'name'), 'type'),
    signature: ast.signature(node).replace(/^type\s+/u, ''),
    ...ast.rangeOf(node),
  };
  return finish(ast, node, symbol, walk, docOverride);
}

function buildVariables(
  ast: Ast,
  node: SyntaxNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode[] {
  const keyword = /^\s*(const|let|var)\b/u.exec(ast.text(node))?.[1] ?? 'var';
  const out: SymbolNode[] = [];
  for (const declarator of ast.kids(node)) {
    if (declarator.type !== 'variable_declarator') {
      continue;
    }
    const name = ast.nameOf(ast.field(declarator, 'name'), 'variable');
    const value = ast.field(declarator, 'value');
    if (value !== undefined && (value.type === 'arrow_function' || value.type === 'function_expression')) {
      out.push(buildAssignedFunction(ast, declarator, value, name, walk, docOverride));
      if (out.length >= LIMITS.maxSymbolsPerFile) {
        break;
      }
      continue;
    }
    const symbol: SymbolNode = {
      kind: keyword === 'const' ? (walk.container === 'class' ? 'field' : 'constant') : 'variable',
      name,
      signature: normalizeSignature(truncate(ast.text(declarator), LIMITS.maxSignatures), LIMITS.maxSignatures),
      ...ast.rangeOf(declarator),
    };
    out.push(finish(ast, node, symbol, walk, docOverride));
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

function buildAssignedFunction(
  ast: Ast,
  declarator: SyntaxNode,
  value: SyntaxNode,
  name: string,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  let signature = name;
  const typeParameters = ast.field(value, 'type_parameters');
  const parameters = ast.field(value, 'parameters');
  const returnType = ast.field(value, 'return_type');
  if (typeParameters !== undefined) {
    signature += ast.text(typeParameters);
  }
  if (parameters !== undefined) {
    signature += ast.text(parameters);
  }
  if (returnType !== undefined) {
    signature += ast.text(returnType);
  }
  if (value.type === 'arrow_function') {
    signature += ' =>';
  }
  const symbol: SymbolNode = {
    kind: 'function',
    name,
    signature: normalizeSignature(signature, LIMITS.maxSignatures),
    ...ast.rangeOf(declarator),
  };
  const doc =
    docOverride ?? ast.docBefore(declarator, COMMENT_TYPES, LIMITS.maxDocChars);
  return finish(ast, declarator, symbol, walk, doc);
}

/** Attach export flag and documentation to a completed symbol. */
function finish(
  ast: Ast,
  node: SyntaxNode,
  symbol: SymbolNode,
  walk: WalkContext,
  docOverride: string | undefined,
): SymbolNode {
  const exported = walk.exported ? { ...symbol, exported: true as const } : symbol;
  const doc = docOverride ?? ast.docBefore(node, COMMENT_TYPES, LIMITS.maxDocChars);
  return doc === undefined ? exported : { ...exported, doc };
}

function truncateSymbols(symbols: SymbolNode[]): SymbolNode[] {
  let budget = LIMITS.maxSymbolsPerFile;
  const visit = (nodes: SymbolNode[]): SymbolNode[] => {
    const kept: SymbolNode[] = [];
    for (const node of nodes) {
      if (budget <= 0) {
        break;
      }
      budget -= 1;
      kept.push(node.children === undefined ? node : { ...node, children: visit(node.children) });
    }
    return kept;
  };
  return visit(symbols);
}

/**
 * Collect the types and modules a TypeScript file depends on.
 *
 * Imports carry the module specifier so the resolver can follow relative paths;
 * type annotations, heritage clauses and `new` expressions carry only a name,
 * which the resolver matches against the import table and the workspace layout.
 */
function collectReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet();
  const language = context.language;
  const skip = builtinTypes(language);

  const addType = (
    node: SyntaxNode | undefined,
    kind: ReferenceKind,
    line: number,
  ): void => {
    set.addTypeNode(ast, node, kind, line, language);
  };

  const addImport = (node: SyntaxNode): void => {
    const source = literalValue(ast.field(node, 'source'));
    const clause = ast.child(node, 'import_clause');
    if (clause === undefined) {
      if (source !== undefined) {
        set.add({ kind: 'import', name: lastSegment(source), source, line: ast.lineOf(node) });
      }
      return;
    }
    for (const part of ast.kids(clause)) {
      if (part.type === 'identifier') {
        set.add({
          kind: 'import',
          name: part.text,
          ...(source === undefined ? {} : { source }),
          line: ast.lineOf(part),
        });
        continue;
      }
      if (part.type === 'named_imports') {
        for (const spec of ast.kids(part)) {
          if (spec.type !== 'import_specifier') {
            continue;
          }
          const alias = ast.field(spec, 'alias');
          set.add({
            kind: 'import',
            name: ast.text(ast.field(spec, 'name')) || ast.text(spec),
            ...(source === undefined ? {} : { source }),
            ...(alias === undefined ? {} : { alias: alias.text }),
            line: ast.lineOf(spec),
          });
        }
        continue;
      }
      if (part.type === 'namespace_import') {
        const name = part.text.replace(/^\*\s*as\s*/u, '').trim();
        set.add({
          kind: 'import',
          name,
          ...(source === undefined ? {} : { source }),
          alias: name,
          line: ast.lineOf(part),
        });
      }
    }
  };

  const addReExport = (node: SyntaxNode): void => {
    const source = literalValue(ast.field(node, 'source'));
    if (source === undefined) {
      return;
    }
    const clause = ast.child(node, 'export_clause');
    if (clause === undefined) {
      set.add({ kind: 'import', name: lastSegment(source), source, line: ast.lineOf(node) });
      return;
    }
    for (const spec of ast.kids(clause)) {
      if (spec.type !== 'export_specifier') {
        continue;
      }
      const alias = ast.field(spec, 'alias');
      set.add({
        kind: 'import',
        name: ast.text(ast.field(spec, 'name')) || ast.text(spec),
        source,
        ...(alias === undefined ? {} : { alias: alias.text }),
        line: ast.lineOf(spec),
      });
    }
  };

  const addHeritage = (node: SyntaxNode): void => {
    const heritage = ast.child(node, 'class_heritage');
    if (heritage === undefined) {
      return;
    }
    for (const clause of ast.kids(heritage)) {
      const kind: ReferenceKind = clause.type === 'extends_clause' ? 'extends' : 'implements';
      for (const child of ast.kids(clause)) {
        addType(child, kind, ast.lineOf(child));
      }
    }
  };

  const addInterfaceHeritage = (node: SyntaxNode): void => {
    const clause = ast.child(node, 'extends_type_clause');
    if (clause === undefined) {
      return;
    }
    for (const child of ast.kids(clause)) {
      addType(child, 'extends', ast.lineOf(child));
    }
  };

  const addNew = (node: SyntaxNode): void => {
    const ctor = ast.field(node, 'constructor');
    if (ctor === undefined) {
      return;
    }
    const name = ctor.text.split('.').pop()?.trim() ?? '';
    if (name.length > 0 && !skip.has(name)) {
      set.add({ kind: 'new', name, line: ast.lineOf(node) });
    }
  };

  const addRequire = (node: SyntaxNode): void => {
    const fn = ast.field(node, 'function');
    if (fn === undefined || fn.text !== 'require') {
      return;
    }
    const args = ast.child(node, 'arguments');
    const first = args === undefined ? undefined : ast.kids(args)[0];
    const source = first === undefined ? undefined : literalValue(first);
    if (source !== undefined) {
      set.add({ kind: 'require', name: lastSegment(source), source, line: ast.lineOf(node) });
    }
  };

  const addAnnotation = (node: SyntaxNode): void => {
    const parent = node.parent;
    let kind: ReferenceKind = 'type';
    if (parent !== null) {
      switch (parent.type) {
        case 'public_field_definition':
        case 'field_definition':
        case 'property_signature':
          kind = 'field';
          break;
        case 'required_parameter':
        case 'optional_parameter':
          kind = 'param';
          break;
        case 'method_definition':
        case 'method_signature':
        case 'function_declaration':
        case 'function_signature':
          if (parent.childForFieldName('return_type')?.startIndex === node.startIndex) {
            kind = 'return';
          }
          break;
        default:
          break;
      }
    }
    addType(ast.field(node, 'type') ?? node, kind, ast.lineOf(node));
  };

  const visit = (node: SyntaxNode): void => {
    switch (node.type) {
      case 'import_statement':
        addImport(node);
        return;
      case 'export_statement':
        addReExport(node);
        break;
      case 'class_declaration':
      case 'abstract_class_declaration':
        addHeritage(node);
        break;
      case 'interface_declaration':
        addInterfaceHeritage(node);
        break;
      case 'new_expression':
        addNew(node);
        break;
      case 'call_expression':
        addRequire(node);
        break;
      case 'type_annotation':
        addAnnotation(node);
        return;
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
