/**
 * Null-safe facade over a tree-sitter tree.
 *
 * `web-tree-sitter` types every child as nullable and every field as
 * `Node | null`; extraction code should not repeat those checks. This class is
 * the only place that touches the raw AST.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import type { Visibility } from '../model/outline.js';
import { collapseWhitespace, normalizeSignature, summarizeDoc, truncate } from '../util/text.js';

export interface LineRange {
  startLine: number;
  endLine: number;
}

export interface SignatureOptions {
  /** Declarations to cut the signature before (usually the body). */
  body?: SyntaxNode | null | undefined;
  /** Strip a leading keyword such as `def ` or `class `. */
  strip?: RegExp;
  /** Strip a trailing character such as Python's `:`. */
  trimTrailing?: RegExp;
  maxChars?: number;
}

export class Ast {
  constructor(readonly source: string) {}

  /** Non-null named children, in source order. */
  kids(node: SyntaxNode | null | undefined): SyntaxNode[] {
    if (node === null || node === undefined) {
      return [];
    }
    const children: SyntaxNode[] = [];
    for (const child of node.namedChildren) {
      if (child !== null) {
        children.push(child);
      }
    }
    return children;
  }

  /** Field child, converting tree-sitter's `null` to `undefined`. */
  field(node: SyntaxNode | null | undefined, name: string): SyntaxNode | undefined {
    if (node === null || node === undefined) {
      return undefined;
    }
    return node.childForFieldName(name) ?? undefined;
  }

  /** First direct child whose type is one of `types`. */
  child(node: SyntaxNode | null | undefined, ...types: readonly string[]): SyntaxNode | undefined {
    if (node === null || node === undefined) {
      return undefined;
    }
    for (const child of this.kids(node)) {
      if (types.includes(child.type)) {
        return child;
      }
    }
    return undefined;
  }

  /** First direct child whose type satisfies `predicate`. */
  childMatching(node: SyntaxNode | null | undefined, predicate: (type: string) => boolean): SyntaxNode | undefined {
    if (node === null || node === undefined) {
      return undefined;
    }
    for (const child of this.kids(node)) {
      if (predicate(child.type)) {
        return child;
      }
    }
    return undefined;
  }

  text(node: SyntaxNode | null | undefined): string {
    return node === null || node === undefined ? '' : node.text;
  }

  /** Source slice for `node`, optionally ending at `endIndex`. */
  slice(node: SyntaxNode | null | undefined, endIndex?: number): string {
    if (node === null || node === undefined) {
      return '';
    }
    const end = endIndex === undefined ? node.endIndex : Math.max(node.startIndex, endIndex);
    return this.source.slice(node.startIndex, end);
  }

  lineOf(node: SyntaxNode): number {
    return node.startPosition.row + 1;
  }

  rangeOf(node: SyntaxNode): LineRange {
    return { startLine: node.startPosition.row + 1, endLine: node.endPosition.row + 1 };
  }

  /** Collapsed declaration text, cut before the body and optionally cleaned. */
  signature(node: SyntaxNode, options: SignatureOptions = {}): string {
    let raw = this.slice(node, options.body?.startIndex);
    if (options.trimTrailing !== undefined) {
      raw = raw.replace(options.trimTrailing, '');
    }
    let text = normalizeSignature(raw, options.maxChars ?? 220);
    if (options.strip !== undefined) {
      text = text.replace(options.strip, '').trim();
    }
    return text;
  }

  /** Documentation attached immediately above `node`. */
  docBefore(
    node: SyntaxNode,
    commentTypes: ReadonlySet<string>,
    maxChars = 160,
  ): string | undefined {
    const parts: string[] = [];
    let cursor = node.previousNamedSibling;
    let collected = 0;
    while (cursor !== null && collected < 12 && commentTypes.has(cursor.type)) {
      parts.unshift(cursor.text);
      collected += 1;
      cursor = cursor.previousNamedSibling;
    }
    if (parts.length === 0) {
      return undefined;
    }
    return summarizeDoc(parts.join('\n'), maxChars);
  }

  /** Text of modifier children (`modifiers`, `accessibility_modifier`, ...). */
  modifierText(node: SyntaxNode): string {
    const parts: string[] = [];
    for (const child of this.kids(node)) {
      if (child.type === 'modifiers' || child.type === 'accessibility_modifier') {
        parts.push(child.text);
      }
    }
    return collapseWhitespace(parts.join(' '));
  }

  /** Normalised visibility from modifier text. */
  visibilityFrom(modifiers: string): Visibility | undefined {
    if (/\bprivate\b/u.test(modifiers)) {
      return 'private';
    }
    if (/\bprotected\b/u.test(modifiers)) {
      return 'protected';
    }
    if (/\binternal\b/u.test(modifiers)) {
      return 'internal';
    }
    if (/\bpublic\b/u.test(modifiers)) {
      return 'public';
    }
    return undefined;
  }

  /** True when the modifiers make the declaration part of the public API. */
  isPublic(modifiers: string): boolean {
    return /\bpublic\b/u.test(modifiers);
  }

  /** Bounded display text for a name node or placeholder. */
  nameOf(node: SyntaxNode | null | undefined, fallback: string): string {
    const raw = collapseWhitespace(this.text(node));
    return raw.length > 0 ? truncate(raw, 80) : fallback;
  }

  /** Count parse-error nodes below `node`. */
  countErrors(node: SyntaxNode): number {
    let errors = 0;
    const stack: SyntaxNode[] = [node];
    while (stack.length > 0) {
      const current = stack.pop();
      if (current === undefined) {
        break;
      }
      if (current.type === 'ERROR') {
        errors += 1;
      }
      for (const child of this.kids(current)) {
        stack.push(child);
      }
    }
    return errors;
  }
}
