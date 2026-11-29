/**
 * Python outline extractor.
 *
 * Functions, classes, methods, properties and module/class assignments are
 * reported; a docstring is the implementation summary whenever one exists.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../config.js';
import type { Reference, SymbolKind, SymbolNode } from '../../model/outline.js';
import { summarizeDoc } from '../../util/text.js';
import { Ast } from '../ast.js';
import { ReferenceSet, lastSegment } from '../reference-set.js';
import type { ExtractContext, ExtractionResult } from '../extract.js';

export function extractPython(context: ExtractContext): ExtractionResult {
  const ast = new Ast(context.source);
  return {
    symbols: truncateSymbols(visitBlock(ast, context.tree.rootNode, 'module')),
    references: collectReferences(ast, context),
  };
}

/** Walk one module or class body; statements are not descended into. */
function visitBlock(ast: Ast, parent: SyntaxNode, container: 'module' | 'class'): SymbolNode[] {
  const out: SymbolNode[] = [];
  for (const child of ast.kids(parent)) {
    if (child.type === 'comment') {
      continue;
    }
    switch (child.type) {
      case 'function_definition':
      case 'async_function_definition':
        out.push(buildFunction(ast, child, container, []));
        break;
      case 'class_definition':
        out.push(buildClass(ast, child, []));
        break;
      case 'decorated_definition': {
        const definition = ast.field(child, 'definition');
        if (definition === undefined) {
          break;
        }
        const decorators = decoratorsOf(ast, child);
        if (definition.type === 'class_definition') {
          out.push(buildClass(ast, definition, decorators));
        } else {
          out.push(buildFunction(ast, definition, container, decorators));
        }
        break;
      }
      case 'expression_statement': {
        const assignment = assignmentInside(ast, child);
        if (assignment !== undefined) {
          out.push(buildAssignment(ast, assignment, container));
        }
        break;
      }
      case 'assignment':
        out.push(buildAssignment(ast, child, container));
        break;
      default:
        break;
    }
    if (out.length >= LIMITS.maxSymbolsPerFile) {
      break;
    }
  }
  return out;
}

function assignmentInside(ast: Ast, expression: SyntaxNode): SyntaxNode | undefined {
  return ast.child(expression, 'assignment');
}

function decoratorsOf(ast: Ast, decorated: SyntaxNode | undefined): string[] {
  if (decorated === undefined) {
    return [];
  }
  const names: string[] = [];
  for (const child of ast.kids(decorated)) {
    if (child.type !== 'decorator') {
      continue;
    }
    const name = /^[\w.]+/u.exec(child.text.trim().replace(/^@/u, ''))?.[0];
    if (name !== undefined) {
      names.push(name);
    }
  }
  return names;
}

function buildFunction(ast: Ast, node: SyntaxNode, container: 'module' | 'class', decorators: readonly string[]): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'block');
  const name = ast.nameOf(ast.field(node, 'name'), 'function');
  const symbol: SymbolNode = {
    kind: functionKind(name, container, decorators),
    name,
    signature: ast.signature(node, { body, trimTrailing: /:\s*$/u, strip: /^(?:async\s+)?def\s+/u }),
    ...ast.rangeOf(node),
    ...(isPrivate(name) ? { visibility: 'private' as const } : {}),
  };
  const doc =
    docstringOf(ast, body) ??
    ast.docBefore(node, new Set(['comment']), LIMITS.maxDocChars) ??
    (decorators.includes('property') ? 'Property accessor.' : undefined);
  return withMeta(symbol, doc, decorators);
}

function functionKind(name: string, container: 'module' | 'class', decorators: readonly string[]): SymbolKind {
  if (decorators.includes('property')) {
    return 'getter';
  }
  if (decorators.some((entry) => entry.endsWith('.setter'))) {
    return 'setter';
  }
  if (name === '__init__' && container === 'class') {
    return 'constructor';
  }
  return container === 'class' ? 'method' : 'function';
}

function buildClass(ast: Ast, node: SyntaxNode, decorators: readonly string[]): SymbolNode {
  const body = ast.field(node, 'body') ?? ast.child(node, 'block');
  const symbol: SymbolNode = {
    kind: 'class',
    name: ast.nameOf(ast.field(node, 'name'), 'class'),
    signature: ast.signature(node, { body, trimTrailing: /:\s*$/u, strip: /^class\s+/u }),
    ...ast.rangeOf(node),
    children: body === undefined ? [] : visitBlock(ast, body, 'class'),
  };
  const doc =
    docstringOf(ast, body) ?? ast.docBefore(node, new Set(['comment']), LIMITS.maxDocChars);
  return withMeta(symbol, doc, decorators);
}

function buildAssignment(ast: Ast, node: SyntaxNode, container: 'module' | 'class'): SymbolNode {
  const name = ast.nameOf(ast.field(node, 'left'), 'constant');
  const typeNode = ast.field(node, 'type');
  const valueNode = ast.field(node, 'right');
  const value = ast.text(valueNode);
  const kind: SymbolKind =
    container === 'class' ? 'field' : /^[A-Z][A-Z0-9_]*$/u.test(name) ? 'constant' : 'variable';

  let signature = name;
  if (typeNode !== undefined) {
    signature += `: ${ast.text(typeNode)}`;
  }
  if (value.length > 0 && isSimpleLiteral(value)) {
    signature += ` = ${value}`;
  }

  const symbol: SymbolNode = {
    kind,
    name,
    signature,
    ...ast.rangeOf(node),
  };
  return withMeta(symbol, ast.docBefore(node, new Set(['comment']), LIMITS.maxDocChars), []);
}

/** First string statement of a body, unquoted and summarised. */
function docstringOf(ast: Ast, body: SyntaxNode | undefined): string | undefined {
  if (body === undefined) {
    return undefined;
  }
  for (const statement of ast.kids(body)) {
    if (statement.type === 'comment') {
      continue;
    }
    if (statement.type !== 'expression_statement') {
      return undefined;
    }
    const literal = ast.kids(statement)[0];
    if (literal === undefined || (literal.type !== 'string' && literal.type !== 'concatenated_string')) {
      return undefined;
    }
    return summarizeDoc(stripStringLiteral(literal.text), LIMITS.maxDocChars);
  }
  return undefined;
}

/** Remove a Python string prefix and the surrounding quotes. */
function stripStringLiteral(raw: string): string {
  let text = raw.trim();
  const prefixed = /^(?:[rRbBuUfF]{1,2})?("""|'''|"|')/u.exec(text);
  if (prefixed === null) {
    return text;
  }
  text = text.slice(prefixed[0].length);
  const delimiter = prefixed[1] ?? '';
  if (delimiter.length > 0 && text.endsWith(delimiter)) {
    text = text.slice(0, -delimiter.length);
  }
  return text;
}

function isSimpleLiteral(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length > 60) {
    return false;
  }
  return (
    /^(?:True|False|None|NotImplemented|Ellipsis)$/u.test(trimmed) ||
    /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/u.test(trimmed) ||
    /^["'].*["']$/u.test(trimmed)
  );
}

function isPrivate(name: string): boolean {
  return name.startsWith('_') && !(name.startsWith('__') && name.endsWith('__'));
}

function withMeta(symbol: SymbolNode, doc: string | undefined, decorators: readonly string[]): SymbolNode {
  let result = symbol;
  if (decorators.length > 0) {
    const prefix = decorators.map((name) => `@${name}`).join(' ');
    result = { ...result, signature: `${prefix} ${result.signature}` };
  }
  return doc === undefined ? result : { ...result, doc };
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

/** Collect imported modules and type hints. */
function collectReferences(ast: Ast, context: ExtractContext): Reference[] {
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
