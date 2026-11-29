/**
 * Workspace index used to resolve references to files.
 *
 * Resolution is deliberately name-based: the index records the package of every
 * Java/Kotlin source file and the module path of every TypeScript/Python file,
 * which is enough to answer "which class is this and where does it live"
 * without a compiler or a language server.
 */

import fs from 'node:fs';
import path from 'node:path';

import { DEFAULT_EXCLUDES, LIMITS } from '../config.js';
import type { LanguageId, Reference } from '../model/outline.js';
import { scanDirectory, type DirNode } from '../scan/walker.js';
import { displayPath, isWithin } from '../util/paths.js';

export interface ProjectFile {
  abs: string;
  rel: string;
  language: LanguageId;
  /** Java/Kotlin type name, derived from the file name. */
  className?: string;
  /** Java/Kotlin package, derived from the source layout. */
  packageName?: string;
}

const RESOLVE_EXTENSIONS: Record<LanguageId, readonly string[]> = {
  typescript: ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'],
  tsx: ['.tsx', '.ts', '.jsx', '.js'],
  javascript: ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'],
  python: ['.py', '.pyi'],
  java: ['.java'],
  kotlin: ['.kt', '.kts'],
};

/** Prefixes that are never part of the workspace, whatever the index says. */
const EXTERNAL_PREFIXES = [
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

const INDEX_CACHE = new Map<string, ProjectIndex>();

export class ProjectIndex {
  private readonly root: string;
  private loaded = false;
  private files: ProjectFile[] = [];
  private readonly bySimpleName = new Map<string, ProjectFile[]>();
  private readonly byQualifiedName = new Map<string, ProjectFile>();

  private constructor(root: string) {
    this.root = root;
  }

  static build(root: string): ProjectIndex {
    const cached = INDEX_CACHE.get(root);
    if (cached !== undefined) {
      return cached;
    }
    const index = new ProjectIndex(root);
    INDEX_CACHE.set(root, index);
    return index;
  }

  /**
   * Build the class index on first use.
   *
   * Conventional lookups (Java/Kotlin package paths, sibling types) never reach
   * this: scanning a large workspace root is expensive, and most references
   * resolve from the source layout alone.
   */
  private load(): void {
    if (this.loaded) {
      return;
    }
    this.loaded = true;
    const deadline = Date.now() + LIMITS.timeBudgetMs;
    const scan = scanDirectory({
      root: this.root,
      maxDepth: LIMITS.maxDepth,
      includeHidden: false,
      excludeNames: DEFAULT_EXCLUDES,
      include: [],
      exclude: [],
      maxFiles: LIMITS.maxScanFiles,
      maxDirs: LIMITS.maxScanDirs,
      deadline,
    });
    const files: ProjectFile[] = [];
    const visit = (node: DirNode): void => {
      for (const file of node.files) {
        files.push(describeFile(file.abs, file.rel, file.language));
      }
      for (const dir of node.dirs) {
        visit(dir);
      }
    };
    visit(scan.root);
    this.files = files;
    for (const file of files) {
      if (file.className === undefined) {
        continue;
      }
      const simple = file.className.toLowerCase();
      const existing = this.bySimpleName.get(simple);
      if (existing === undefined) {
        this.bySimpleName.set(simple, [file]);
      } else {
        existing.push(file);
      }
      const qualified = `${file.packageName ?? ''}.${file.className}`.replace(/^\./u, '').toLowerCase();
      this.byQualifiedName.set(qualified, file);
    }
  }

  /** Resolve one reference against the index; unresolved references stay as-is. */
  resolve(reference: Reference, fromFile: string, language: LanguageId, root: string): Reference {
    const source = reference.source;

    if (reference.kind === 'import' || reference.kind === 'require') {
      if (source === undefined) {
        return reference;
      }
      if (source.startsWith('.')) {
        const target = resolveRelativeModule(fromFile, source, language, root);
        return target === undefined ? reference : withPath(reference, target, root);
      }
      if (language === 'typescript' || language === 'tsx' || language === 'javascript') {
        return { ...reference, external: true };
      }
      if (EXTERNAL_PREFIXES.some((prefix) => source.startsWith(prefix))) {
        return { ...reference, external: true };
      }
      const conventional = resolveConventionalImport(source, fromFile, root, language);
      if (conventional !== undefined) {
        return withPath(reference, conventional, root);
      }
      if (language === 'python') {
        const module = resolvePythonModule(root, source);
        if (module !== undefined) {
          return withPath(reference, module, root);
        }
      }
      this.load();
      const qualified = this.byQualifiedName.get(source.toLowerCase());
      if (qualified !== undefined) {
        return withPath(reference, qualified.abs, root);
      }
      const byClass = this.findClass(source.split('.').pop() ?? source);
      if (byClass !== undefined) {
        return withPath(reference, byClass.abs, root);
      }
      return { ...reference, external: true };
    }

    const sibling = resolveSiblingType(fromFile, reference.name, root, language);
    if (sibling !== undefined) {
      return withPath(reference, sibling, root);
    }
    // Only Java/Kotlin files are keyed by class name; scanning a large root for
    // a TypeScript or Python name would cost seconds and never match.
    if (language !== 'java' && language !== 'kotlin') {
      return reference;
    }
    const target = this.findClass(reference.name, fromFile);
    return target === undefined ? reference : withPath(reference, target.abs, root);
  }

  private findClass(name: string, fromFile?: string): ProjectFile | undefined {
    this.load();
    const candidates = this.bySimpleName.get(name.toLowerCase());
    if (candidates === undefined) {
      return undefined;
    }
    if (candidates.length === 1) {
      return candidates[0];
    }
    if (fromFile !== undefined) {
      const fromPackage = this.packageOf(fromFile);
      if (fromPackage !== undefined) {
        const samePackage = candidates.find((candidate) => candidate.packageName === fromPackage);
        if (samePackage !== undefined) {
          return samePackage;
        }
      }
    }
    return candidates[0];
  }

  private packageOf(abs: string): string | undefined {
    for (const file of this.files) {
      if (file.abs === abs) {
        return file.packageName;
      }
    }
    return undefined;
  }

  get size(): number {
    this.load();
    return this.files.length;
  }
}

/** Derive class and package names from the conventional source layout. */
export function describeFile(abs: string, rel: string, language: LanguageId): ProjectFile {
  if (language !== 'java' && language !== 'kotlin') {
    return { abs, rel, language };
  }
  const segments = rel.split('/');
  const fileName = segments[segments.length - 1] ?? '';
  const dot = fileName.lastIndexOf('.');
  const className = dot > 0 ? fileName.slice(0, dot) : fileName;

  let start = -1;
  for (let index = segments.length - 2; index >= 0; index -= 1) {
    const segment = segments[index];
    if (segment === 'java' || segment === 'kotlin' || segment === 'scala') {
      start = index;
      break;
    }
  }
  const packageSegments = start >= 0 ? segments.slice(start + 1, -1) : segments.slice(0, -1);
  return {
    abs,
    rel,
    language,
    className,
    ...(packageSegments.length > 0 ? { packageName: packageSegments.join('.') } : {}),
  };
}

function withPath(reference: Reference, targetAbs: string, root: string): Reference {
  return { ...reference, path: displayPath(targetAbs, root) };
}

/** Root of the module that owns `filePath`, derived from its Maven/Gradle layout. */
function moduleRootOf(filePath: string): string | undefined {
  const posix = filePath.split(path.sep).join('/');
  const marker = '/src/';
  const index = posix.indexOf(marker);
  if (index <= 0) {
    return undefined;
  }
  return filePath.slice(0, index);
}

function existingFileWithinRoot(candidate: string, root: string): string | undefined {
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

/**
 * Resolve `com.acme.repo.OrderRepo` from the standard source layout.
 *
 * Probing the module's `src/main/java` (and sibling layouts) is both faster and
 * more reliable than a whole-workspace index, which may hit its scan budget in a
 * monorepo.
 */
function resolveConventionalImport(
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
function resolveSiblingType(
  fromFile: string,
  name: string,
  root: string,
  language: LanguageId,
): string | undefined {
  const directory = path.dirname(fromFile);
  const extensions = RESOLVE_EXTENSIONS[language].filter((extension) => extension !== '.pyi');
  for (const extension of extensions) {
    const found = existingFileWithinRoot(path.join(directory, `${name}${extension}`), root);
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
}

function resolveRelativeModule(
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
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) {
        continue;
      }
      const real = fs.realpathSync(candidate);
      // A relative specifier may climb out of the workspace; never report a
      // target outside the root even when the file exists.
      if (!isWithin(root, real)) {
        continue;
      }
      return real;
    } catch {
      // Try the next candidate.
    }
  }
  return undefined;
}

function resolvePythonModule(root: string, module: string): string | undefined {
  const relative = module.replace(/\./gu, '/');
  for (const base of [root, path.join(root, 'src')]) {
    const candidate = path.resolve(base, `${relative}.py`);
    if (!isWithin(root, candidate)) {
      continue;
    }
    try {
      const stat = fs.statSync(candidate);
      if (!stat.isFile()) {
        continue;
      }
      const real = fs.realpathSync(candidate);
      if (isWithin(root, real)) {
        return real;
      }
    } catch {
      // Try the next base directory.
    }
  }
  return undefined;
}

/**
 * Resolve every reference of one file.
 *
 * Type uses that were not imported directly are matched against the import map
 * first, so `Order` used in a method signature resolves to whichever module
 * supplied it, and only then against the global class index.
 */
export function resolveFileReferences(
  references: readonly Reference[],
  fromFile: string,
  language: LanguageId,
  root: string,
  index: ProjectIndex,
  declaredNames: ReadonlySet<string> = new Set<string>(),
): Reference[] {
  const importSources = new Map<string, string>();
  for (const reference of references) {
    if ((reference.kind === 'import' || reference.kind === 'require') && reference.source !== undefined) {
      importSources.set(reference.name, reference.source);
    }
  }
  const selfPath = displayPath(fromFile, root);
  return references.map((reference) => {
    if (declaredNames.has(reference.name)) {
      return { ...reference, path: selfPath };
    }
    if (reference.kind === 'import' || reference.kind === 'require') {
      return index.resolve(reference, fromFile, language, root);
    }
    const source = importSources.get(reference.name);
    if (source !== undefined) {
      const importReference = index.resolve(
        { kind: 'import', name: reference.name, source, line: reference.line },
        fromFile,
        language,
        root,
      );
      if (importReference.path !== undefined) {
        return { ...reference, source, path: importReference.path };
      }
      if (importReference.external === true) {
        return { ...reference, source, external: true };
      }
    }
    return index.resolve(reference, fromFile, language, root);
  });
}
