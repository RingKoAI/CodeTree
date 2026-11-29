/**
 * Language registry: which files are parsed, by which grammar, and how.
 */

import type { LanguageId } from '../model/outline.js';
import { extractJava } from './langs/java.js';
import { extractKotlin } from './langs/kotlin.js';
import { extractPython } from './langs/python.js';
import { extractTypescript } from './langs/typescript.js';
import type { Extractor } from './extract.js';

export interface LanguageDefinition {
  id: LanguageId;
  label: string;
  grammar: string;
  extensions: readonly string[];
  extract: Extractor;
}

export const LANGUAGE_BY_ID: Record<LanguageId, LanguageDefinition> = {
  typescript: {
    id: 'typescript',
    label: 'TypeScript',
    grammar: 'tree-sitter-typescript.wasm',
    extensions: ['.ts', '.mts', '.cts'],
    extract: extractTypescript,
  },
  tsx: {
    id: 'tsx',
    label: 'TSX',
    grammar: 'tree-sitter-tsx.wasm',
    extensions: ['.tsx'],
    extract: extractTypescript,
  },
  javascript: {
    id: 'javascript',
    label: 'JavaScript',
    grammar: 'tree-sitter-javascript.wasm',
    extensions: ['.js', '.mjs', '.cjs'],
    extract: extractTypescript,
  },
  python: {
    id: 'python',
    label: 'Python',
    grammar: 'tree-sitter-python.wasm',
    extensions: ['.py', '.pyi'],
    extract: extractPython,
  },
  java: {
    id: 'java',
    label: 'Java',
    grammar: 'tree-sitter-java.wasm',
    extensions: ['.java'],
    extract: extractJava,
  },
  kotlin: {
    id: 'kotlin',
    label: 'Kotlin',
    grammar: 'tree-sitter-kotlin.wasm',
    extensions: ['.kt', '.kts'],
    extract: extractKotlin,
  },
};

/** JSX files are parsed with the TSX grammar, which is a superset of JSX. */
const EXTRA_EXTENSIONS: ReadonlyArray<readonly [string, LanguageId]> = [['.jsx', 'tsx']];

export const LANGUAGES: readonly LanguageDefinition[] = Object.values(LANGUAGE_BY_ID);

const EXTENSION_INDEX: ReadonlyMap<string, LanguageId> = buildExtensionIndex();

function buildExtensionIndex(): Map<string, LanguageId> {
  const index = new Map<string, LanguageId>();
  for (const definition of Object.values(LANGUAGE_BY_ID)) {
    for (const extension of definition.extensions) {
      index.set(extension, definition.id);
    }
  }
  for (const [extension, id] of EXTRA_EXTENSIONS) {
    index.set(extension, id);
  }
  return index;
}

/** Map a file path to a supported language, or `undefined` for ignored files. */
export function languageForFile(filePath: string): LanguageId | undefined {
  const dot = filePath.lastIndexOf('.');
  if (dot < 0) {
    return undefined;
  }
  const extension = filePath.slice(dot).toLowerCase();
  return EXTENSION_INDEX.get(extension);
}

/** All extensions the server understands, used in documentation and errors. */
export function supportedExtensions(): string[] {
  return [...EXTENSION_INDEX.keys()].sort();
}

export function isLanguageId(value: string): value is LanguageId {
  return Object.prototype.hasOwnProperty.call(LANGUAGE_BY_ID, value);
}

export function languageLabel(id: LanguageId): string {
  return LANGUAGE_BY_ID[id].label;
}
