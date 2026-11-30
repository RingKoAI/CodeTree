/**
 * Reference collection for the extractors.
 *
 * Every extractor records names as written; the resolver decides later whether a
 * name points into the workspace. Duplicates collapse to the strongest
 * relationship so an imported class used in five signatures appears once.
 */

import type { Node as SyntaxNode } from 'web-tree-sitter';

import type { LanguageId, Reference, ReferenceKind, ReferenceList } from '../model/outline.js';
import type { Ast } from './ast.js';

export interface ReferenceDraft {
  kind: ReferenceKind;
  name: string;
  source?: string;
  alias?: string;
  line: number;
  /** True when the target is known to be outside the workspace (system header). */
  external?: boolean;
  /** True for runtime/dynamic edges (`import()`, `require()`, `Class.forName`). */
  dynamic?: boolean;
}

const KIND_PRIORITY: Record<ReferenceKind, number> = {
  import: 0,
  require: 1,
  extends: 2,
  implements: 3,
  new: 4,
  field: 5,
  param: 6,
  return: 7,
  type: 8,
  call: 9,
};

/** Types that are language built-ins and never worth a row. */
const BUILTIN_TYPES: Record<LanguageId, readonly string[]> = {
  typescript: [
    'string',
    'number',
    'boolean',
    'any',
    'unknown',
    'never',
    'void',
    'object',
    'symbol',
    'bigint',
    'undefined',
    'null',
    'this',
    'Array',
    'ReadonlyArray',
    'Record',
    'Partial',
    'Required',
    'Readonly',
    'Pick',
    'Omit',
    'Map',
    'Set',
    'WeakMap',
    'WeakSet',
    'ReadonlyMap',
    'ReadonlySet',
    'Date',
    'Promise',
    'RegExp',
    'Error',
    'JSON',
    'Math',
    'Object',
    'String',
    'Number',
    'Boolean',
  ],
  tsx: [],
  javascript: ['Object', 'Array', 'Promise', 'Map', 'Set', 'Date', 'Error', 'JSON', 'Math'],
  python: ['str', 'int', 'float', 'bool', 'bytes', 'list', 'dict', 'set', 'tuple', 'object', 'type', 'None'],
  java: [
    'void',
    'boolean',
    'byte',
    'char',
    'short',
    'int',
    'long',
    'float',
    'double',
    'String',
    'Object',
    'Integer',
    'Long',
    'Boolean',
    'Character',
    'Byte',
    'Short',
    'Float',
    'Double',
    'Number',
    'Void',
    'Class',
    'Enum',
    'Iterable',
    'Comparable',
    'Runnable',
    'Throwable',
    'Exception',
    'RuntimeException',
  ],
  kotlin: [
    'Int',
    'Long',
    'Short',
    'Byte',
    'Float',
    'Double',
    'Boolean',
    'Char',
    'String',
    'Unit',
    'Any',
    'Nothing',
    'Array',
    'List',
    'MutableList',
    'Map',
    'MutableMap',
    'Set',
    'MutableSet',
    'Pair',
    'Triple',
    'Result',
    'Sequence',
    'Iterable',
  ],
  go: [
    'bool',
    'byte',
    'complex64',
    'complex128',
    'error',
    'float32',
    'float64',
    'int',
    'int8',
    'int16',
    'int32',
    'int64',
    'rune',
    'string',
    'uint',
    'uint8',
    'uint16',
    'uint32',
    'uint64',
    'uintptr',
    'any',
    'comparable',
  ],
  rust: [
    'i8',
    'i16',
    'i32',
    'i64',
    'i128',
    'isize',
    'u8',
    'u16',
    'u32',
    'u64',
    'u128',
    'usize',
    'f32',
    'f64',
    'bool',
    'char',
    'str',
    'String',
    'Vec',
    'Option',
    'Result',
    'Box',
    'Rc',
    'Arc',
    'HashMap',
    'BTreeMap',
    'HashSet',
    'BTreeSet',
    'VecDeque',
    'Cow',
    'Path',
    'PathBuf',
    'Duration',
    'Cell',
    'RefCell',
    'Mutex',
    'RwLock',
    'Iterator',
    'IntoIterator',
    'Debug',
    'Clone',
    'Copy',
    'Default',
    'PartialEq',
    'Eq',
    'Hash',
    'Ord',
    'PartialOrd',
    'Send',
    'Sync',
    'Sized',
    'ToString',
    'From',
    'Into',
    'TryFrom',
    'TryInto',
    'Error',
    'Self',
  ],
  c: [
    'void',
    'char',
    'short',
    'int',
    'long',
    'float',
    'double',
    'signed',
    'unsigned',
    '_Bool',
    'bool',
    'size_t',
    'ssize_t',
    'ptrdiff_t',
    'int8_t',
    'int16_t',
    'int32_t',
    'int64_t',
    'uint8_t',
    'uint16_t',
    'uint32_t',
    'uint64_t',
    'FILE',
  ],
  cpp: [
    'void',
    'char',
    'short',
    'int',
    'long',
    'float',
    'double',
    'signed',
    'unsigned',
    'bool',
    'size_t',
    'ptrdiff_t',
    'int8_t',
    'int16_t',
    'int32_t',
    'int64_t',
    'uint8_t',
    'uint16_t',
    'uint32_t',
    'uint64_t',
    'string',
    'vector',
    'map',
    'unordered_map',
    'set',
    'unordered_set',
    'pair',
    'tuple',
    'optional',
    'unique_ptr',
    'shared_ptr',
    'weak_ptr',
  ],
  dart: [
    'int',
    'double',
    'num',
    'String',
    'bool',
    'dynamic',
    'void',
    'Object',
    'List',
    'Map',
    'Set',
    'Future',
    'Stream',
    'Iterable',
    'Duration',
    'DateTime',
    'Uri',
    'Error',
    'Exception',
    'Never',
    'Null',
    'Function',
    'Comparable',
  ],
  swift: [
    'Int',
    'Int8',
    'Int16',
    'Int32',
    'Int64',
    'UInt',
    'UInt8',
    'UInt16',
    'UInt32',
    'UInt64',
    'Double',
    'Float',
    'Bool',
    'String',
    'Character',
    'Array',
    'Dictionary',
    'Set',
    'Optional',
    'Any',
    'AnyObject',
    'Void',
    'Error',
    'Result',
    'Task',
    'Range',
    'ClosedRange',
    'Codable',
    'Equatable',
    'Hashable',
    'Identifiable',
  ],
};

const BUILTIN_SETS = new Map<LanguageId, ReadonlySet<string>>();

export function builtinTypes(language: LanguageId): ReadonlySet<string> {
  const cached = BUILTIN_SETS.get(language);
  if (cached !== undefined) {
    return cached;
  }
  const list = language === 'tsx' ? BUILTIN_TYPES.typescript : BUILTIN_TYPES[language];
  const set = new Set(list);
  BUILTIN_SETS.set(language, set);
  return set;
}

/** Last segment of a qualified name (`com.acme.Foo` -> `Foo`). */
export function lastSegment(qualified: string): string {
  const clean = qualified.replace(/\/\*$/u, '').replace(/;\s*$/u, '');
  return clean.split(/[.:/]/u).filter((part) => part.length > 0).pop() ?? clean;
}

/** Value of a string-literal node without its quotes. */
export function literalValue(node: SyntaxNode | null | undefined): string | undefined {
  if (node === null || node === undefined) {
    return undefined;
  }
  const text = node.text.trim();
  const match = /^['"`](.*)['"`]$/su.exec(text);
  if (match?.[1] !== undefined) {
    return match[1];
  }
  return text.length > 0 ? text : undefined;
}

/**
 * Type names inside a type node (`Foo`, `Foo<Bar>`, `a.b.Foo`, `Foo?`).
 *
 * Qualified types contribute their last segment, which is the name that can be
 * matched against the file name or import table.
 */
export function typeNames(ast: Ast, node: SyntaxNode | null | undefined, language: LanguageId): string[] {
  if (node === null || node === undefined) {
    return [];
  }
  const skip = builtinTypes(language);
  const names: string[] = [];
  const seen = new Set<string>();
  const visit = (current: SyntaxNode): void => {
    if (
      current.type === 'type_identifier' ||
      current.type === 'identifier' ||
      current.type === 'simple_identifier'
    ) {
      const name = current.text;
      if (
        name.length > 0 &&
        name !== '_' &&
        name !== 'Self' &&
        name !== 'self' &&
        name !== 'super' &&
        name !== 'crate' &&
        !skip.has(name) &&
        !seen.has(name)
      ) {
        seen.add(name);
        names.push(name);
      }
      return;
    }
    if (current.type === 'scoped_type_identifier' || current.type === 'scoped_identifier') {
      const name = current.text.split(/::|\./u).pop() ?? '';
      if (name.length > 0 && !skip.has(name) && !seen.has(name)) {
        seen.add(name);
        names.push(name);
      }
      return;
    }
    for (const child of ast.kids(current)) {
      visit(child);
    }
  };
  visit(node);
  return names;
}

/** Collects drafts and collapses duplicates in one pass at the end. */
export class ReferenceSet {
  private readonly drafts: ReferenceDraft[] = [];
  private readonly detailed: boolean;

  constructor(detailed = false) {
    this.detailed = detailed;
  }

  add(draft: ReferenceDraft): void {
    if (draft.name.length > 0) {
      this.drafts.push(draft);
    }
  }

  addTypeNode(ast: Ast, node: SyntaxNode | null | undefined, kind: ReferenceKind, line: number, language: LanguageId): void {
    for (const name of typeNames(ast, node, language)) {
      this.add({ kind, name, line });
    }
  }

  finish(limit: number): ReferenceList {
    if (this.detailed) {
      const seen = new Set<string>();
      const references: Reference[] = [];
      for (const draft of this.drafts) {
        const key = `${draft.kind}\u0000${draft.name}\u0000${draft.line}\u0000${draft.source ?? ''}\u0000${draft.alias ?? ''}`;
        if (seen.has(key)) {
          continue;
        }
        seen.add(key);
        references.push({ ...draft });
      }
      references.sort(
        (left, right) =>
          left.line - right.line ||
          KIND_PRIORITY[left.kind] - KIND_PRIORITY[right.kind] ||
          left.name.localeCompare(right.name),
      );
      return limited(references, limit);
    }
    const byName = new Map<string, Reference>();
    for (const draft of this.drafts) {
      const existing = byName.get(draft.name);
      if (existing === undefined) {
        byName.set(draft.name, { ...draft });
        continue;
      }
      if (KIND_PRIORITY[draft.kind] < KIND_PRIORITY[existing.kind]) {
        const source = draft.source ?? existing.source;
        const alias = draft.alias ?? existing.alias;
        byName.set(draft.name, {
          ...draft,
          ...(source === undefined ? {} : { source }),
          ...(alias === undefined ? {} : { alias }),
        });
        continue;
      }
      if (existing.source === undefined && draft.source !== undefined) {
        existing.source = draft.source;
      }
      if (existing.alias === undefined && draft.alias !== undefined) {
        existing.alias = draft.alias;
      }
      if (existing.external !== true && draft.external === true) {
        existing.external = true;
      }
      if (existing.dynamic !== true && draft.dynamic === true) {
        existing.dynamic = true;
      }
    }
    const references = [...byName.values()];
    references.sort(
      (left, right) =>
        KIND_PRIORITY[left.kind] - KIND_PRIORITY[right.kind] || left.name.localeCompare(right.name),
    );
    return limited(references, limit);
  }

  get size(): number {
    return this.drafts.length;
  }
}

/** Slice a reference list and record whether the cap actually dropped rows. */
function limited(references: Reference[], limit: number): ReferenceList {
  const result = references.slice(0, limit) as ReferenceList;
  if (references.length > limit) {
    result.referencesTruncated = true;
    result.referenceLimit = limit;
    result.totalReferences = references.length;
  }
  return result;
}
