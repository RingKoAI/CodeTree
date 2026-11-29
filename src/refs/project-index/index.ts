/**
 * Workspace index used to resolve references to files.
 *
 * Resolution is deliberately name-based: the index records the package of every
 * Java/Kotlin source file and the module path of every TypeScript/Python file,
 * which is enough to answer "which class is this and where does it live"
 * without a compiler or a language server.
 */

import { DEFAULT_EXCLUDES, LIMITS } from '../../config.js';
import type { LanguageId, Reference } from '../../model/outline.js';
import { scanDirectory, type DirNode } from '../../scan/walker.js';
import { displayPath } from '../../util/paths.js';
import {
  EXTERNAL_PREFIXES,
  resolveConventionalImport,
  resolveLanguageImport,
  resolvePythonModule,
  resolveRelativeModule,
  resolveSiblingType,
  resolveWorkspaceImport,
} from './resolvers.js';

export interface ProjectFile {
  abs: string;
  rel: string;
  language: LanguageId;
  /** Java/Kotlin type name, derived from the file name. */
  className?: string;
  /** Java/Kotlin package, derived from the source layout. */
  packageName?: string;
}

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
    if (reference.external === true) {
      return reference;
    }
    const source = reference.source;

    if (reference.kind === 'import' || reference.kind === 'require') {
      if (source === undefined) {
        return reference;
      }
      const languageTarget = resolveLanguageImport(source, fromFile, language, root);
      if (languageTarget === 'external') {
        return { ...reference, external: true };
      }
      if (languageTarget !== undefined) {
        return withPath(reference, languageTarget, root);
      }
      if (source.startsWith('.')) {
        const target = resolveRelativeModule(fromFile, source, language, root);
        return target === undefined ? reference : withPath(reference, target, root);
      }
      if (language === 'typescript' || language === 'tsx' || language === 'javascript') {
        const workspaceTarget = resolveWorkspaceImport(source, language, root);
        if (workspaceTarget !== undefined) {
          return withPath(reference, workspaceTarget, root);
        }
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
