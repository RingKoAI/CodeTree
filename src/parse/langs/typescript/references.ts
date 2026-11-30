/**
 * TypeScript / TSX / JavaScript references.
 *
 * Imports carry the module specifier so the resolver can follow relative paths;
 * type annotations, heritage clauses and `new` expressions carry only a name,
 * which the resolver matches against the import table and the workspace layout.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import { LIMITS } from '../../../config.js';
import type { Reference, ReferenceKind } from '../../../model/outline.js';
import { Ast } from '../../ast.js';
import { ReferenceSet, builtinTypes, lastSegment, literalValue } from '../../reference-set.js';
import type { ExtractContext } from '../../extract.js';

export function collectTypescriptReferences(ast: Ast, context: ExtractContext): Reference[] {
  const set = new ReferenceSet(context.detailed);
  const language = context.language;
  const skip = builtinTypes(language);

  const addType = (node: SyntaxNode | undefined, kind: ReferenceKind, line: number): void => {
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
      const namespace = ast.child(node, 'namespace_export');
      const alias = namespace === undefined ? undefined : ast.text(ast.field(namespace, 'name')).trim();
      set.add({
        kind: 'import',
        name: '*',
        source,
        ...(alias === undefined || alias.length === 0 ? {} : { alias }),
        line: ast.lineOf(node),
      });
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
    if (fn === undefined) {
      return;
    }
    if (fn.type === 'import' || fn.text === 'import') {
      const args = ast.child(node, 'arguments');
      const first = args === undefined ? undefined : ast.kids(args)[0];
      const source = first === undefined ? undefined : literalValue(first);
      if (source !== undefined) {
        set.add({ kind: 'import', name: moduleName(source), source, line: ast.lineOf(node), dynamic: true });
      }
      return;
    }
    if (fn.text !== 'require') {
      return;
    }
    const args = ast.child(node, 'arguments');
    const first = args === undefined ? undefined : ast.kids(args)[0];
    const source = first === undefined ? undefined : literalValue(first);
    if (source !== undefined) {
      set.add({ kind: 'require', name: moduleName(source), source, line: ast.lineOf(node), dynamic: true });
    }
  };

  const addCall = (node: SyntaxNode): void => {
    const fn = ast.field(node, 'function');
    if (fn === undefined || fn.text === 'require' || fn.text === 'import' || fn.type === 'import') {
      return;
    }
    if (fn.type === 'identifier') {
      set.add({ kind: 'call', name: fn.text, line: ast.lineOf(node) });
      return;
    }
    if (fn.type === 'member_expression') {
      const property = ast.field(fn, 'property');
      if (property !== undefined) {
        set.add({ kind: 'call', name: property.text, line: ast.lineOf(node) });
      }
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
        addCall(node);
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

  return set.finish(context.detailed === true ? LIMITS.maxDetailedReferences : LIMITS.maxReferences);
}

/** Module name without a path extension; dynamic imports have no local binding. */
function moduleName(source: string): string {
  const base = source.split('/').pop() ?? source;
  return base.replace(/\.[^.]+$/u, '');
}
