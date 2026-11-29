/**
 * Compile a grep pattern; invalid expressions become actionable errors.
 */

import { ToolError } from '../../errors.js';
import type { GrepArgs } from './schema.js';

export function buildMatcher(args: GrepArgs): (text: string) => boolean {
  const caseSensitive = args.case_sensitive ?? true;
  const regex = args.regex ?? true;
  let source = regex ? args.pattern : escapeRegExp(args.pattern);
  if (args.word === true) {
    source = `\\b(?:${source})\\b`;
  }
  let expression: RegExp;
  try {
    expression = new RegExp(source, caseSensitive ? 'u' : 'iu');
  } catch (error) {
    throw new ToolError(
      'INVALID_ARGUMENT',
      `Invalid regular expression: ${error instanceof Error ? error.message : 'unknown error'}`,
    );
  }
  return (text: string) => expression.test(text);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}
