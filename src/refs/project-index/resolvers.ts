/**
 * Path and language-specific reference resolution.
 *
 * Every resolver answers one question: which file in the workspace implements
 * this import specifier? Compilers are not available, so the rules are
 * conventional layouts (Maven/Gradle, Cargo, Go modules, Dart packages, Swift
 * packages) plus a bounded filesystem probe.
 */

import fs from 'node:fs';
import path from 'node:path';

import type { LanguageId } from '../../model/outline.js';
import { isWithin } from '../../util/paths.js';

export const RESOLVE_EXTENSIONS: Record<LanguageId, readonly string[]> = {
  typescript: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
  tsx: ['.tsx', '.ts', '.jsx', '.js'],
  javascript: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'],
  python: ['.py', '.pyw', '.py3', '.pyi'],
  java: ['.java'],
  kotlin: ['.kt', '.kts'],
  go: ['.go'],
  rust: ['.rs'],
  c: ['.c', '.h'],
  cpp: ['.cpp', '.cc', '.cxx', '.hpp', '.hh', '.hxx'],
  dart: ['.dart'],
  swift: ['.swift'],
};

/** Prefixes that are never part of the workspace, whatever the index says. */
export const EXTERNAL_PREFIXES = [
  'java.',
  'javax.',
  'jdk.',
  'sun.',
  'kotlin.',
  'kotlinx.',
  'android.',
  'androidx.',
  'com.google.android.',
];

export type LanguageImport = string | 'external' | undefined;

/** Resolve an import for languages with dedicated layout rules. */
export function resolveLanguageImport(
  source: string,
  fromFile: string,
  language: LanguageId,
  root: string,
): LanguageImport {
  switch (language) {
    case 'go':
      return resolveGoImport(source, fromFile, root);
    case 'rust':
      return resolveRustImport(source, fromFile, root);
    case 'dart':
      return resolveDartImport(source, fromFile, root);
    case 'swift':
      return resolveSwiftImport(source, root);
    case 'c':
    case 'cpp':
      return resolveInclude(source, fromFile, root);
    default:
      return undefined;
  }
}

export function existingFileWithinRoot(candidate: string, root: string): string | undefined {
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) {
      return undefined;
    }
    const real = fs.realpathSync(candidate);
    return isWithin(root, real) ? real : undefined;
  } catch {
    return undefined;
  }
}

function firstFileIn(directory: string, extensions: readonly string[], root: string): string | undefined {
  try {
    const entries = fs.readdirSync(directory, { withFileTypes: true });
    const files = entries
      .filter((entry) => entry.isFile() && extensions.some((extension) => entry.name.endsWith(extension)))
      .map((entry) => entry.name)
      .sort();
    for (const name of files) {
      const found = existingFileWithinRoot(path.join(directory, name), root);
      if (found !== undefined) {
        return found;
      }
    }
  } catch {
    // Missing directory.
  }
  return undefined;
}

/** Directory of the nearest ancestor file with `name`, without leaving `root`. */
function findUpwards(startFile: string, name: string, root: string): string | undefined {
  let directory = path.dirname(startFile);
  for (;;) {
    const candidate = path.join(directory, name);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    if (directory === root || !isWithin(root, directory)) {
      return undefined;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
}

/** Go: `example.com/acme/repo` resolves against go.mod's module path or a path suffix. */
function resolveGoImport(source: string, fromFile: string, root: string): LanguageImport {
  const modulePath = goModulePath(fromFile, root);
  let relative: string | undefined;
  if (modulePath !== undefined && source === modulePath) {
    relative = '';
  } else if (modulePath !== undefined && source.startsWith(`${modulePath}/`)) {
    relative = source.slice(modulePath.length + 1);
  } else if (!source.includes('.')) {
    // Standard library (`fmt`, `net/http`) has no dot in its first segment.
    return 'external';
  } else {
    relative = source;
  }

  const segments = relative.split('/').filter((segment) => segment.length > 0);
  for (let index = 0; index <= segments.length; index += 1) {
    const directory = path.join(root, ...segments.slice(index));
    const target = firstFileIn(directory, ['.go'], root);
    if (target !== undefined) {
      return target;
    }
  }
  return 'external';
}

function goModulePath(fromFile: string, root: string): string | undefined {
  const mod = findUpwards(fromFile, 'go.mod', root);
  if (mod === undefined) {
    return undefined;
  }
  try {
    const match = /^module\s+(\S+)/mu.exec(fs.readFileSync(mod, 'utf8'));
    return match?.[1];
  } catch {
    return undefined;
  }
}

/** Rust: crate/self/super module paths; other roots are third-party crates. */
function resolveRustImport(source: string, fromFile: string, root: string): LanguageImport {
  const segments = source.split('::').filter((segment) => segment.length > 0);
  const first = segments[0];
  if (first === undefined) {
    return undefined;
  }
  if (first === 'std' || first === 'core' || first === 'alloc' || first === 'proc_macro') {
    return 'external';
  }

  let base: string;
  if (first === 'crate') {
    segments.shift();
    base = path.join(root, 'src');
    if (!fs.existsSync(base)) {
      base = root;
    }
  } else if (first === 'self') {
    segments.shift();
    base = path.dirname(fromFile);
  } else if (first === 'super') {
    segments.shift();
    base = path.dirname(path.dirname(fromFile));
  } else {
    return 'external';
  }

  const stem = path.join(base, ...segments);
  for (const candidate of [`${stem}.rs`, path.join(stem, 'mod.rs')]) {
    const found = existingFileWithinRoot(candidate, root);
    if (found !== undefined) {
      return found;
    }
  }
  // The last segment is usually a type in the module named by its parent.
  if (segments.length > 1) {
    const parent = path.join(base, ...segments.slice(0, -1));
    for (const candidate of [`${parent}.rs`, path.join(parent, 'mod.rs')]) {
      const found = existingFileWithinRoot(candidate, root);
      if (found !== undefined) {
        return found;
      }
    }
  }
  const module = firstFileIn(stem, ['.rs'], root);
  return module ?? undefined;
}

/** Dart: dart: is SDK, package: maps to lib/, otherwise a relative file. */
function resolveDartImport(source: string, fromFile: string, root: string): LanguageImport {
  if (source.startsWith('dart:')) {
    return 'external';
  }
  if (source.startsWith('package:')) {
    const relative = source.slice('package:'.length).split('/').slice(1).join('/');
    for (const base of [path.join(root, 'lib'), path.join(root, 'lib', 'src'), root]) {
      const found = existingFileWithinRoot(path.join(base, relative), root);
      if (found !== undefined) {
        return found;
      }
    }
    return 'external';
  }
  const candidate = path.resolve(path.dirname(fromFile), source);
  return existingFileWithinRoot(candidate, root);
}

/** Swift: package targets live under Sources/<Module>/; otherwise a system module. */
function resolveSwiftImport(source: string, root: string): LanguageImport {
  const module = source.split('.')[0] ?? source;
  const candidates = [
    path.join(root, `${module}.swift`),
    path.join(root, 'Sources', module),
    path.join(root, 'src', module),
  ];
  for (const candidate of candidates) {
    const found = existingFileWithinRoot(candidate, root);
    if (found !== undefined) {
      return found;
    }
    const file = firstFileIn(candidate, ['.swift'], root);
    if (file !== undefined) {
      return file;
    }
  }
  return 'external';
}

/** C/C++: quoted includes resolve next to the file and in conventional include dirs. */
function resolveInclude(source: string, fromFile: string, root: string): LanguageImport {
  const bases: string[] = [path.dirname(fromFile), root, path.join(root, 'include'), path.join(root, 'src')];
  let directory = path.dirname(fromFile);
  while (directory !== root && isWithin(root, directory)) {
    bases.push(path.join(directory, 'include'));
    const parent = path.dirname(directory);
    if (parent === directory) {
      break;
    }
    directory = parent;
  }
  for (const base of bases) {
    const found = existingFileWithinRoot(path.join(base, source), root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

/** Root of the module that owns `filePath`, derived from its Maven/Gradle layout. */
export function moduleRootOf(filePath: string): string | undefined {
  const posix = filePath.split(path.sep).join('/');
  const marker = '/src/';
  const index = posix.indexOf(marker);
  if (index <= 0) {
    return undefined;
  }
  return filePath.slice(0, index);
}

/**
 * Resolve `com.acme.repo.OrderRepo` from the standard source layout.
 *
 * Probing the module's `src/main/java` (and sibling layouts) is both faster and
 * more reliable than a whole-workspace index, which may hit its scan budget in a
 * monorepo.
 */
export function resolveConventionalImport(
  source: string,
  fromFile: string,
  root: string,
  language: LanguageId,
): string | undefined {
  if (language !== 'java' && language !== 'kotlin') {
    return undefined;
  }
  const segments = source.split('.').filter((segment) => segment.length > 0);
  const className = segments.pop();
  if (className === undefined || className === '*') {
    return undefined;
  }
  const relative = [...segments, className].join('/');
  const extensions = language === 'kotlin' ? ['.kt', '.kts'] : ['.java'];
  const bases: string[] = [];
  const moduleRoot = moduleRootOf(fromFile);
  if (moduleRoot !== undefined) {
    bases.push(
      path.join(moduleRoot, 'src', 'main', 'java'),
      path.join(moduleRoot, 'src', 'main', 'kotlin'),
      path.join(moduleRoot, 'src', 'test', 'java'),
      path.join(moduleRoot, 'src', 'test', 'kotlin'),
      path.join(moduleRoot, 'src'),
      moduleRoot,
    );
  }
  bases.push(
    root,
    path.join(root, 'src', 'main', 'java'),
    path.join(root, 'src', 'main', 'kotlin'),
    path.join(root, 'src'),
  );
  for (const base of bases) {
    for (const extension of extensions) {
      const found = existingFileWithinRoot(path.join(base, `${relative}${extension}`), root);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

/** Same-package references live next to the file; probe them directly. */
export function resolveSiblingType(
  fromFile: string,
  name: string,
  root: string,
  language: LanguageId,
): string | undefined {
  const directory = path.dirname(fromFile);
  const extensions = RESOLVE_EXTENSIONS[language].filter((extension) => extension !== '.pyi');
  for (const extension of extensions) {
    const basename = `${name}${extension}`;
    if (!hasExactEntry(directory, basename)) {
      continue;
    }
    const found = existingFileWithinRoot(path.join(directory, basename), root);
    if (found !== undefined) {
      return found;
    }
  }
  if (language !== 'go' && language !== 'dart' && language !== 'rust' && language !== 'swift') {
    return undefined;
  }
  // Go, Dart, Rust and Swift use lower-case file names; try a case-insensitive
  // match for those languages only. C/C++ headers in particular must not match
  // a type name against an unrelated lower-case source file on case-insensitive
  // filesystems such as Windows.
  try {
    const lower = name.toLowerCase();
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isFile()) {
        continue;
      }
      const stem = entry.name.replace(/\.[^.]+$/u, '').toLowerCase();
      if (stem !== lower) {
        continue;
      }
      const found = existingFileWithinRoot(path.join(directory, entry.name), root);
      if (found !== undefined) {
        return found;
      }
    }
  } catch {
    // Directory unreadable; keep the reference unresolved.
  }
  return undefined;
}

function hasExactEntry(directory: string, basename: string): boolean {
  try {
    return fs.readdirSync(directory).includes(basename);
  } catch {
    return false;
  }
}

export function resolveRelativeModule(
  fromFile: string,
  specifier: string,
  language: LanguageId,
  root: string,
): string | undefined {
  const base = path.resolve(path.dirname(fromFile), specifier);
  const extensions = RESOLVE_EXTENSIONS[language];
  const candidates: string[] = [base];
  const hasExtension = /\.[a-z]+$/iu.test(base);
  if (!hasExtension) {
    for (const extension of extensions) {
      candidates.push(`${base}${extension}`);
    }
    for (const extension of extensions) {
      candidates.push(path.join(base, `index${extension}`));
    }
  } else {
    // TypeScript emits `./x.js` while the source is `./x.ts`; try the source
    // extensions for the same stem before giving up.
    const stem = base.replace(/\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu, '');
    for (const extension of extensions) {
      candidates.push(`${stem}${extension}`);
    }
  }
  for (const candidate of candidates) {
    const found = existingFileWithinRoot(candidate, root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

export function resolvePythonModule(root: string, module: string): string | undefined {
  const relative = module.replace(/\./gu, '/');
  for (const base of [root, path.join(root, 'src')]) {
    const candidate = path.resolve(base, `${relative}.py`);
    const found = existingFileWithinRoot(candidate, root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}
