/**
 * Kotlin outline extractor.
 *
 * The prebuilt Kotlin grammar predates the others and emits MISSING recovery
 * nodes for some legal constructs. Extraction therefore stays conservative:
 * declaration kinds come from source-text inspection of the header, and parse
 * errors are reported by the caller instead of being hidden.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../config.js';
import type { Reference, ReferenceKind, SymbolKind, SymbolNode } from '../../model/outline.js';
import { summarizeDoc } from '../../util/text.js';
import { Ast } from '../ast.js';
import { ReferenceSet, lastSegment } from '../reference-set.js';
import type { ExtractContext, ExtractionResult } from '../extract.js';

interface WalkContext {
  ast: Ast;
  container: 'module' | 'class' | 'object';
}

export function extractKotlin(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: collect({ ast, container: 'module' }, context.tree.rootNode),
    references: collectReferences(ast, context),
  };
}

function collect(walk: WalkContext, parent: SyntaxNode): SymbolNode[] {
  const out: SymbolNode[] = [];
  let pendingDoc: string | undefined;
  for (const child of walk.ast.kids(parent)) {
    if (child.type === 'import_list') {
      // The Kotlin grammar attaches a comment that follows the imports to the
      // import list instead of to the declaration; carry it forward.
      pendingDoc = trailingComment(walk.ast, child) ?? pendingDoc;
      continue;
    }
    const symbol = buildMember(walk, child, pendingDoc);
    if (symbol !== undefined) {
      out.push(symbol);
      pendingDoc = undefined;
    }
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

/** Last documentation comment inside `node`, if any. */
function trailingComment(ast: Ast, node: SyntaxNode): string | undefined {
  let found: string | undefined;
  const visit = (current: SyntaxNode): void => {
    if (current.type === 'multiline_comment' || current.type === 'line_comment') {
      found = summarizeDoc(current.text, LIMITS.maxDocChars) ?? found;
      return;
    }
    for (const child of ast.kids(current)) {
      visit(child);
    }
  };
  visit(node);
  return found;
}

function buildMember(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode | undefined {
  switch (node.type) {
    case 'class_declaration':
      return buildClass(walk, node, docOverride);
    case 'object_declaration':
      return buildObject(walk, node, undefined, docOverride);
    case 'companion_object':
      return buildObject(walk, node, 'Companion', docOverride);
    case 'function_declaration':
      return buildFunction(walk, node, docOverride);
    case 'property_declaration':
      return buildProperty(walk, node, docOverride);
    case 'secondary_constructor':
    case 'constructor_declaration':
      return buildConstructor(walk, node, docOverride);
    case 'enum_entry':
      return buildEnumEntry(walk, node, docOverride);
    default:
      return undefined;
  }
}

function buildClass(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const { ast } = walk;
  const body = ast.child(node, 'class_body', 'enum_class_body');
  const header = ast.slice(node, body?.startIndex);
  const kind = klassKind(header);
  const children = body === undefined ? [] : collect({ ast, container: 'class' }, body);
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind,
    name: ast.nameOf(ast.child(node, 'type_identifier'), kind),
    signature:
      kind === 'enum'
        ? ast.signature(node, { body }).replace(/\benum\s+class\s+/u, '')
        : ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function klassKind(header: string): SymbolKind {
  if (/\bannotation\s+class\b/u.test(header)) {
    return 'annotation';
  }
  if (/\benum\s+class\b/u.test(header)) {
    return 'enum';
  }
  if (/\binterface\b/u.test(header)) {
    return 'interface';
  }
  return 'class';
}

function buildObject(
  walk: WalkContext,
  node: SyntaxNode,
  forcedName: string | undefined,
  docOverride: string | undefined,
): SymbolNode {
  const { ast } = walk;
  const body = ast.child(node, 'class_body');
  const children = body === undefined ? [] : collect({ ast, container: 'object' }, body);
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: 'object',
    name: forcedName ?? ast.nameOf(ast.child(node, 'type_identifier'), 'object'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    children,
    ...(visibility === undefined ? {} : { visibility }),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function buildFunction(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const { ast } = walk;
  const body = ast.child(node, 'function_body');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: walk.container === 'module' ? 'function' : 'method',
    name: ast.nameOf(ast.child(node, 'simple_identifier'), 'function'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function buildConstructor(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const { ast } = walk;
  const body = ast.child(node, 'function_body', 'statements');
  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const symbol: SymbolNode = {
    kind: 'constructor',
    name: ast.nameOf(ast.child(node, 'simple_identifier'), 'constructor'),
    signature: ast.signature(node, { body }),
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function buildProperty(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const { ast } = walk;
  const binding = ast.text(ast.child(node, 'binding_pattern_kind')).trim() || 'val';
  const variable = ast.child(node, 'variable_declaration');
  const name = ast.nameOf(variable === undefined ? undefined : ast.child(variable, 'simple_identifier'), 'property');
  const typeNode = typeOf(ast, variable) ?? typeOf(ast, node);
  const typeText = ast.text(typeNode).replace(/\s+/gu, ' ').trim();
  const initializer = initializerText(ast, node);

  let signature = `${binding} ${name}${typeText.length > 0 ? `: ${typeText}` : ''}`;
  if (initializer !== undefined) {
    signature += ` = ${initializer}`;
  }

  const modifiers = ast.modifierText(node);
  const visibility = ast.visibilityFrom(modifiers);
  const kind: SymbolKind =
    walk.container === 'module' ? (/^val$/u.test(binding) ? 'constant' : 'variable') : 'property';
  const symbol: SymbolNode = {
    kind,
    name,
    signature,
    ...ast.rangeOf(node),
    ...(visibility === undefined ? {} : { visibility }),
    ...(ast.isPublic(modifiers) ? { exported: true } : {}),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function buildEnumEntry(walk: WalkContext, node: SyntaxNode, docOverride: string | undefined): SymbolNode {
  const { ast } = walk;
  const first = ast.kids(node)[0];
  const symbol: SymbolNode = {
    kind: 'constant',
    name: ast.nameOf(first, 'entry'),
    signature: ast.signature(node),
    ...ast.rangeOf(node),
  };
  return withDoc(ast, node, symbol, docOverride);
}

function typeOf(ast: Ast, node: SyntaxNode | undefined): SyntaxNode | undefined {
  if (node === undefined) {
    return undefined;
  }
  return ast.child(node, 'user_type') ?? ast.child(node, 'nullable_type');
}

/** First initializer-like child, bounded; long call-looking expressions are omitted. */
function initializerText(ast: Ast, node: SyntaxNode): string | undefined {
  const skip = new Set(['binding_pattern_kind', 'variable_declaration', 'modifiers', 'getter', 'setter']);
  for (const child of ast.kids(node)) {
    if (skip.has(child.type)) {
      continue;
    }
    const text = child.text.replace(/\s+/gu, ' ').trim();
    if (text.length === 0) {
      continue;
    }
    if (/^[A-Za-z_][\w.]*\(/u.test(text) && text.length > 60) {
      return undefined;
    }
    return text.length <= 80 ? text : `${text.slice(0, 77)}...`;
  }
  return undefined;
}

function withDoc(
  ast: Ast,
  node: SyntaxNode,
  symbol: SymbolNode,
  docOverride: string | undefined,
): SymbolNode {
  const doc = docOverride ?? ast.docBefore(node, new Set(['multiline_comment', 'line_comment']), LIMITS.maxDocChars);
  return doc === undefined ? symbol : { ...symbol, doc };
}

/**
 * Collect the types a Kotlin file depends on.
 *
 * Constructor-invoked supertypes live in `constructor_invocation` (a class) and
 * bare types in `user_type` (an interface), which is the distinction an agent
 * cares about when reading a class header.
 */
function collectReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet();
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
    if (params === undefined) {
      return;
    }
    for (const param of ast.kids(params)) {
      if (param.type === 'parameter') {
        addTypes(typeOf(ast, param), 'param', ast.lineOf(param));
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
        addTypes(typeOf(ast, node), 'param', ast.lineOf(node));
        break;
      }
      case 'function_declaration': {
        addParameters(node);
        const returnType = typeOf(ast, node);
        if (returnType !== undefined) {
          addTypes(returnType, 'return', ast.lineOf(returnType));
        }
        break;
      }
      case 'property_declaration': {
        const variable = ast.child(node, 'variable_declaration');
        const type = typeOf(ast, variable) ?? typeOf(ast, node);
        addTypes(type, insideClass(node) ? 'field' : 'type', ast.lineOf(node));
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
