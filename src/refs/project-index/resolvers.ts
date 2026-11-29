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

interface WorkspaceLayout {
  /** Package name -> package directory. */
  readonly packages: ReadonlyMap<string, string>;
  /** tsconfig `paths` aliases, longest pattern first. */
  readonly aliases: ReadonlyArray<{ pattern: string; targets: readonly string[] }>;
  readonly baseUrl: string;
}

const WORKSPACE_LAYOUTS = new Map<string, WorkspaceLayout>();

/**
 * Resolve a monorepo package import or a tsconfig path alias.
 *
 * A workspace package such as `@ringko-ai/config` resolves through the package
 * directory and its `exports`/`main` entry, not through `node_modules`. This is
 * the difference between an `(external)` row and a usable cross-package edge in
 * a pnpm workspace.
 */
export function resolveWorkspaceImport(
  source: string,
  language: LanguageId,
  root: string,
): string | undefined {
  if (source.startsWith('.') || source.startsWith('/') || source.startsWith('#')) {
    return undefined;
  }
  const layout = workspaceLayout(root);
  const packageName = packageNameOf(source);
  if (packageName !== undefined) {
    const packageDirectory = layout.packages.get(packageName);
    if (packageDirectory !== undefined) {
      const subpath = source === packageName ? '' : source.slice(packageName.length + 1);
      const target = resolvePackageTarget(packageDirectory, subpath, language, root);
      if (target !== undefined) {
        return target;
      }
    }
  }
  return resolvePathAlias(source, layout, language, root);
}

function packageNameOf(source: string): string | undefined {
  const segments = source.split('/');
  if (segments[0]?.startsWith('@') === true) {
    if (segments.length < 2 || segments[1]?.length === 0) {
      return undefined;
    }
    return `${segments[0]}/${segments[1]}`;
  }
  return segments[0]?.length === 0 ? undefined : segments[0];
}

function workspaceLayout(root: string): WorkspaceLayout {
  const cached = WORKSPACE_LAYOUTS.get(root);
  if (cached !== undefined) {
    return cached;
  }
  const packages = new Map<string, string>();
  const rootPackage = readJson(path.join(root, 'package.json'));
  const rootName = stringField(rootPackage, 'name');
  if (rootName !== undefined) {
    packages.set(rootName, root);
  }
  const patterns = workspacePatterns(root, rootPackage);
  for (const pattern of patterns) {
    const negative = pattern.startsWith('!');
    const body = negative ? pattern.slice(1) : pattern;
    const matches = expandWorkspacePattern(root, body);
    for (const directory of matches) {
      const manifest = readJson(path.join(directory, 'package.json'));
      const name = stringField(manifest, 'name');
      if (name === undefined) {
        continue;
      }
      if (negative) {
        if (packages.get(name) === directory) {
          packages.delete(name);
        }
      } else {
        packages.set(name, directory);
      }
    }
  }
  if (packages.size <= (rootName === undefined ? 0 : 1)) {
    // A workspace without a manifest is common in small fixtures; accept the
    // usual package roots without scanning the whole tree.
    for (const base of ['packages', 'apps', 'libs']) {
      const directory = path.join(root, base);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory() || entry.name.startsWith('.')) {
          continue;
        }
        const packageDirectory = path.join(directory, entry.name);
        const manifest = readJson(path.join(packageDirectory, 'package.json'));
        const name = stringField(manifest, 'name');
        if (name !== undefined) {
          packages.set(name, packageDirectory);
        }
      }
    }
  }
  const tsconfig = readJson(path.join(root, 'tsconfig.json')) ?? readJson(path.join(root, 'tsconfig.base.json'));
  const compilerOptions = isRecord(tsconfig) && isRecord(tsconfig['compilerOptions']) ? tsconfig['compilerOptions'] : undefined;
  const baseUrl = path.resolve(
    root,
    compilerOptions !== undefined && typeof compilerOptions['baseUrl'] === 'string'
      ? compilerOptions['baseUrl']
      : '.',
  );
  const aliases: Array<{ pattern: string; targets: readonly string[] }> = [];
  if (compilerOptions !== undefined && isRecord(compilerOptions['paths'])) {
    for (const [pattern, value] of Object.entries(compilerOptions['paths'])) {
      if (!Array.isArray(value)) {
        continue;
      }
      const targets = value.filter((item): item is string => typeof item === 'string');
      if (targets.length > 0) {
        aliases.push({ pattern, targets });
      }
    }
    aliases.sort((left, right) => right.pattern.length - left.pattern.length);
  }
  const layout: WorkspaceLayout = { packages, aliases, baseUrl };
  WORKSPACE_LAYOUTS.set(root, layout);
  return layout;
}

function workspacePatterns(root: string, rootPackage: unknown): string[] {
  const patterns: string[] = [];
  if (isRecord(rootPackage)) {
    const workspaces = rootPackage['workspaces'];
    if (Array.isArray(workspaces)) {
      patterns.push(...workspaces.filter((item): item is string => typeof item === 'string'));
    } else if (isRecord(workspaces) && Array.isArray(workspaces['packages'])) {
      patterns.push(...workspaces['packages'].filter((item): item is string => typeof item === 'string'));
    }
  }
  try {
    const yaml = fs.readFileSync(path.join(root, 'pnpm-workspace.yaml'), 'utf8');
    let inPackages = false;
    for (const line of yaml.split(/\r?\n/u)) {
      if (/^\s*packages\s*:/u.test(line)) {
        inPackages = true;
        continue;
      }
      if (inPackages && /^\s*[A-Za-z]/u.test(line)) {
        inPackages = false;
      }
      if (!inPackages) {
        continue;
      }
      const match = /^\s*-\s*['"]?([^'"]+)['"]?\s*$/u.exec(line);
      if (match?.[1] !== undefined) {
        patterns.push(match[1].trim());
      }
    }
  } catch {
    // pnpm-workspace.yaml is optional.
  }
  return patterns;
}

/** Expand a small workspace glob such as `packages/*` or `apps/*` without scanning node_modules. */
function expandWorkspacePattern(root: string, pattern: string): string[] {
  const normalized = pattern.replace(/^\.\//u, '').replace(/\/+$/u, '');
  if (normalized.length === 0) {
    return [];
  }
  const parts = normalized.split('/');
  const results: string[] = [];
  const walk = (directory: string, index: number): void => {
    if (results.length > 500) {
      return;
    }
    if (index === parts.length) {
      results.push(directory);
      return;
    }
    const part = parts[index];
    if (part === undefined) {
      return;
    }
    if (part === '**') {
      walk(directory, index + 1);
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          walk(path.join(directory, entry.name), index);
        }
      }
      return;
    }
    if (part === '*') {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(directory, { withFileTypes: true });
      } catch {
        return;
      }
      for (const entry of entries) {
        if (entry.isDirectory() && !entry.name.startsWith('.') && entry.name !== 'node_modules') {
          walk(path.join(directory, entry.name), index + 1);
        }
      }
      return;
    }
    walk(path.join(directory, part), index + 1);
  };
  walk(root, 0);
  return results;
}

function resolvePackageTarget(
  packageDirectory: string,
  subpath: string,
  language: LanguageId,
  root: string,
): string | undefined {
  const candidates: string[] = [];
  if (subpath.length > 0) {
    candidates.push(path.join(packageDirectory, subpath));
    candidates.push(path.join(packageDirectory, 'src', subpath));
  } else {
    const manifest = readJson(path.join(packageDirectory, 'package.json'));
    collectPackageEntries(manifest, candidates);
    candidates.push(path.join(packageDirectory, 'src', 'index'));
    candidates.push(path.join(packageDirectory, 'index'));
    candidates.push(path.join(packageDirectory, 'src', 'main'));
  }
  for (const candidate of candidates) {
    const found = resolveFileCandidate(candidate, language, root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function collectPackageEntries(manifest: unknown, out: string[]): void {
  if (!isRecord(manifest)) {
    return;
  }
  const exportsField = manifest['exports'];
  if (exportsField !== undefined) {
    collectExportEntries(exportsField, out);
  }
  for (const field of ['module', 'main', 'types', 'typings'] as const) {
    const value = manifest[field];
    if (typeof value === 'string') {
      out.push(value);
    }
  }
}

/** Collect every string target so a missing `types` path can fall back to `import`. */
function collectExportEntries(value: unknown, out: string[]): void {
  if (typeof value === 'string') {
    out.push(value);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectExportEntries(item, out);
    }
    return;
  }
  if (!isRecord(value)) {
    return;
  }
  if ('.' in value) {
    collectExportEntries(value['.'], out);
    return;
  }
  const keys = Object.keys(value);
  if (keys.some((key) => key.startsWith('.'))) {
    // Subpath export map with no root entry: a root import has no target.
    return;
  }
  const preferred = ['types', 'import', 'default', 'module', 'require', 'node', 'development'];
  for (const key of preferred) {
    if (key in value) {
      collectExportEntries(value[key], out);
    }
  }
  for (const item of Object.values(value)) {
    collectExportEntries(item, out);
  }
}

function resolvePathAlias(
  source: string,
  layout: WorkspaceLayout,
  language: LanguageId,
  root: string,
): string | undefined {
  for (const alias of layout.aliases) {
    const star = alias.pattern.indexOf('*');
    if (star < 0) {
      if (source !== alias.pattern) {
        continue;
      }
      for (const target of alias.targets) {
        const found = resolveFileCandidate(path.resolve(layout.baseUrl, target), language, root);
        if (found !== undefined) {
          return found;
        }
      }
      continue;
    }
    const prefix = alias.pattern.slice(0, star);
    const suffix = alias.pattern.slice(star + 1);
    if (!source.startsWith(prefix) || !source.endsWith(suffix)) {
      continue;
    }
    const captured = source.slice(prefix.length, source.length - suffix.length);
    for (const target of alias.targets) {
      const expanded = target.replace('*', captured);
      const found = resolveFileCandidate(path.resolve(layout.baseUrl, expanded), language, root);
      if (found !== undefined) {
        return found;
      }
    }
  }
  return undefined;
}

function resolveFileCandidate(candidate: string, language: LanguageId, root: string): string | undefined {
  const extensions = RESOLVE_EXTENSIONS[language];
  const hasExtension = /\.[^./\\]+$/u.test(candidate);
  const candidates = [candidate];
  if (!hasExtension) {
    for (const extension of extensions) {
      candidates.push(`${candidate}${extension}`);
    }
    for (const extension of extensions) {
      candidates.push(path.join(candidate, `index${extension}`));
    }
  } else {
    const stem = candidate.replace(/\.(?:js|jsx|mjs|cjs|ts|tsx|mts|cts)$/iu, '');
    for (const extension of extensions) {
      candidates.push(`${stem}${extension}`);
    }
  }
  for (const item of candidates) {
    const found = existingFileWithinRoot(item, root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function readJson(file: string): unknown {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    const withoutComments = raw
      .replace(/\/\*[\s\S]*?\*\//gu, '')
      .replace(/(^|[^:])\/\/.*$/gmu, '$1')
      .replace(/,\s*([}\]])/gu, '$1');
    return JSON.parse(withoutComments);
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringField(value: unknown, field: string): string | undefined {
  return isRecord(value) && typeof value[field] === 'string' ? value[field] : undefined;
}
