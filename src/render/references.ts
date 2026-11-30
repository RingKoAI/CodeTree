/**
 * Reference block renderer.
 *
 * One row per referenced type or module, with the local target path when the
 * workspace index could resolve it. This is what turns an outline into "what
 * does this file actually depend on".
 */

import type { Reference, ReferenceKind } from '../model/outline.js';
import { escapeForDisplay, truncate } from '../util/text.js';

const KIND_LABEL: Record<ReferenceKind, string> = {
  import: 'imp',
  require: 'req',
  extends: 'ext',
  implements: 'impl',
  field: 'field',
  param: 'param',
  return: 'ret',
  type: 'type',
  new: 'new',
  call: 'call',
};

export interface ReferenceRenderOptions {
  /** Maximum characters for one source specifier. */
  maxSourceChars?: number;
  /** True when the per-file reference cap dropped rows. */
  truncated?: boolean;
}

export function renderReferenceLines(
  references: readonly Reference[],
  options: ReferenceRenderOptions = {},
): string[] {
  if (references.length === 0) {
    return [];
  }
  const maxSource = options.maxSourceChars ?? 60;
  const resolved = references.filter((reference) => reference.path !== undefined).length;
  const external = references.filter((reference) => reference.external === true).length;
  const summary = [`${references.length} total`];
  if (resolved > 0) {
    summary.push(`${resolved} resolved`);
  }
  if (external > 0) {
    summary.push(`${external} external`);
  }

  const lines: string[] = [`references (${summary.join(', ')}):`];
  references.forEach((reference, index) => {
    const branch = index === references.length - 1 ? '└─' : '├─';
    const parts: string[] = [`  ${branch} ${KIND_LABEL[reference.kind].padEnd(5)} ${escapeForDisplay(reference.name)}`];
    if (reference.alias !== undefined && reference.alias !== reference.name) {
      parts.push(`as ${escapeForDisplay(reference.alias)}`);
    }
    if (reference.source !== undefined) {
      parts.push(` ${truncate(escapeForDisplay(reference.source), maxSource)}`);
    }
    if (reference.path !== undefined) {
      parts.push(`  -> ${reference.path}`);
    } else if (reference.external === true) {
      parts.push('  (external)');
    }
    lines.push(parts.join(''));
  });
  if (options.truncated === true) {
    lines.push('... (reference limit reached; results may be incomplete; narrow the path or use grep)');
  }
  return lines;
}
