/**
 * Text normalisation helpers used by every language extractor and renderer.
 */

/** Collapse every whitespace run into a single space and trim the ends. */
export function collapseWhitespace(value: string): string {
  return value.replace(/\s+/gu, ' ').trim();
}

/** Cut `value` to `max` characters, appending `...` when truncated. */
export function truncate(value: string, max: number): string {
  if (max <= 3) {
    return value.length <= max ? value : value.slice(0, Math.max(0, max));
  }
  if (value.length <= max) {
    return value;
  }
  return `${value.slice(0, max - 3).trimEnd()}...`;
}

/** Replace control characters so a name cannot forge extra tree rows. */
export function escapeForDisplay(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f]/gu, (char) => `\\x${char.charCodeAt(0).toString(16).padStart(2, '0')}`);
}

const DOC_TAG = /^@[A-Za-z]/u;

/**
 * Reduce a documentation comment to its first sentence.
 *
 * Handles JSDoc/KDoc block comments, `//`/`///` line comments and Python `#`
 * comments. Tag lines such as `@param` are dropped: agents need the intent,
 * not the annotation schema.
 */
export function summarizeDoc(raw: string, maxChars: number): string | undefined {
  const cleaned = cleanComment(raw);
  if (cleaned.length === 0) {
    return undefined;
  }
  const sentence = firstSentence(cleaned);
  const summary = truncate(sentence, maxChars);
  return summary.length > 0 ? summary : undefined;
}

/** Strip comment delimiters, decoration and tag lines from a comment block. */
export function cleanComment(raw: string): string {
  const lines = raw.split(/\r?\n/u);
  const kept: string[] = [];
  for (const line of lines) {
    let text = line.trim();
    text = text.replace(/^\/\*+!?/u, '');
    text = text.replace(/^<!--/u, '');
    text = text.replace(/^\/\/[/!]?/u, '');
    text = text.replace(/^#+!?/u, '');
    text = text.replace(/^\*+\/?/u, '');
    text = text.replace(/-->$/u, '');
    text = text.replace(/\*\/$/u, '');
    text = text.trim();
    if (text.length === 0) {
      continue;
    }
    if (DOC_TAG.test(text)) {
      continue;
    }
    text = text.replace(/^[-*+]\s+/u, '');
    kept.push(text);
  }
  return collapseWhitespace(kept.join(' '));
}

/** Return the first sentence of already-cleaned prose. */
export function firstSentence(value: string): string {
  const abbreviation = new Set(['e.g.', 'i.e.', 'etc.', 'vs.', 'cf.', 'approx.', 'no.', 'fig.']);
  let rest = value.trim();
  let sentence = '';
  while (rest.length > 0) {
    const match = /^(.+?[.!?。！？])(?:\s+|$)/u.exec(rest);
    if (match?.[1] === undefined) {
      return (sentence.length > 0 ? `${sentence} ${rest}` : rest).trim();
    }
    sentence = (sentence.length > 0 ? `${sentence} ${match[1]}` : match[1]).trim();
    rest = rest.slice(match[0].length).trimStart();
    const lastWord = sentence.split(/\s+/u).pop()?.toLowerCase() ?? '';
    const continues = abbreviation.has(lastWord) || /(?:^|\s)[A-Za-z]\.$/u.test(sentence);
    if (!continues) {
      return sentence;
    }
  }
  return sentence;
}

/** Normalise a declaration slice into a single-line signature. */
export function normalizeSignature(raw: string, maxChars: number): string {
  let text = collapseWhitespace(raw);
  text = text.replace(/[\s;,{]+$/u, '');
  text = text.replace(/\s*\{$/u, '');
  text = text.replace(/=>$/u, '');
  text = text.replace(/=\s*$/u, '');
  return truncate(text, maxChars);
}

/** Count lines in a source text, matching editor line numbering. */
export function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) {
      lines += 1;
    }
  }
  if (text.endsWith('\n')) {
    lines -= 1;
  }
  return lines;
}
