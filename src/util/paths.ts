/**
 * Path canonicalisation and workspace containment.
 *
 * Every requested path is resolved to a real path before it is opened, and the
 * real path must stay inside one of the configured roots. Symlinks and Windows
 * junctions are therefore resolved before the containment check rather than
 * afterwards.
 */

import fs from 'node:fs';
import path from 'node:path';

import { ToolError } from '../errors.js';

export interface RootSet {
  readonly roots: readonly string[];
}

const MAX_PATH_LENGTH = 4_096;

/** Compare two canonical paths using platform rules. */
export function samePath(left: string, right: string): boolean {
  if (process.platform === 'win32') {
    return left.toLowerCase() === right.toLowerCase();
  }
  return left === right;
}

/** True when `candidate` equals `base` or sits strictly inside it. */
export function isWithin(base: string, candidate: string): boolean {
  const relative = path.relative(base, candidate);
  if (relative === '') {
    return true;
  }
  if (path.isAbsolute(relative)) {
    return false;
  }
  return relative !== '..' && !relative.startsWith(`..${path.sep}`);
}

/** Canonicalise the configured roots and reject entries that are not directories. */
export function createRootSet(candidates: readonly string[], cwd: string = process.cwd()): RootSet {
  const requested = candidates.length > 0 ? candidates : [cwd];
  const roots: string[] = [];
  for (const candidate of requested) {
    const absolute = path.resolve(cwd, candidate);
    let real: string;
    try {
      real = fs.realpathSync(absolute);
    } catch {
      throw new ToolError('INVALID_ARGUMENT', `Workspace root does not exist: ${absolute}`);
    }
    let stat: fs.Stats;
    try {
      stat = fs.statSync(real);
    } catch {
      throw new ToolError('IO_ERROR', `Workspace root is not readable: ${absolute}`);
    }
    if (!stat.isDirectory()) {
      throw new ToolError('INVALID_ARGUMENT', `Workspace root is not a directory: ${absolute}`);
    }
    if (!roots.some((existing) => samePath(existing, real))) {
      roots.push(real);
    }
  }
  if (roots.length === 0) {
    throw new ToolError('INVALID_ARGUMENT', 'At least one workspace root is required.');
  }
  return { roots };
}

export interface ResolvedPath {
  /** Canonical absolute path. */
  real: string;
  /** Root that contains the path. */
  root: string;
  /** Path relative to the root, using forward slashes; `.` for the root itself. */
  display: string;
  /** Filesystem type of the resolved path. */
  kind: 'file' | 'directory';
}

export type PathKind = 'file' | 'directory' | 'any';

/** Resolve a caller-provided path and enforce root containment and type. */
export function resolveRequestedPath(raw: string, roots: RootSet, kind: PathKind): ResolvedPath {
  if (typeof raw !== 'string') {
    throw new ToolError('INVALID_ARGUMENT', 'The path must be a string.');
  }
  const candidate = raw.trim();
  if (candidate.length === 0) {
    throw new ToolError('INVALID_ARGUMENT', 'The path must not be empty.');
  }
  if (candidate.length > MAX_PATH_LENGTH) {
    throw new ToolError('INVALID_ARGUMENT', `The path exceeds ${MAX_PATH_LENGTH} characters.`);
  }
  if (candidate.includes('\u0000')) {
    throw new ToolError('INVALID_ARGUMENT', 'The path must not contain a NUL byte.');
  }

  const absolute = path.resolve(process.cwd(), candidate);
  const fromCwd = tryRealpath(absolute);
  const cwdInsideRoot = fromCwd !== undefined && roots.roots.some((entry) => isWithin(entry, fromCwd));
  let real: string | undefined;
  if (fromCwd !== undefined && cwdInsideRoot) {
    real = fromCwd;
  } else {
    // The server may run outside its workspace; a relative path therefore has
    // to be tried under every configured root before it is rejected.
    real = findUnderRoots(candidate, roots);
    if (real === undefined && fromCwd !== undefined) {
      const allowed = roots.roots.join(', ');
      throw new ToolError(
        'PATH_OUTSIDE_ROOT',
        `Path is outside the configured workspace roots: ${candidate}. Allowed roots: ${allowed}`,
      );
    }
  }
  if (real === undefined) {
    throw new ToolError('PATH_NOT_FOUND', `Path does not exist: ${candidate}`);
  }

  const root = roots.roots.find((entry) => isWithin(entry, real));
  if (root === undefined) {
    const allowed = roots.roots.join(', ');
    throw new ToolError(
      'PATH_OUTSIDE_ROOT',
      `Path is outside the configured workspace roots: ${candidate}. Allowed roots: ${allowed}`,
    );
  }

  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new ToolError('IO_ERROR', `Path is not readable: ${candidate}`);
  }

  if (kind === 'file' && !stat.isFile()) {
    throw new ToolError('NOT_A_FILE', `Path is not a file: ${candidate}`);
  }
  if (kind === 'directory' && !stat.isDirectory()) {
    throw new ToolError('NOT_A_DIRECTORY', `Path is not a directory: ${candidate}`);
  }

  return { real, root, display: displayPath(real, root), kind: stat.isDirectory() ? 'directory' : 'file' };
}

/** Realpath of `candidate`, or `undefined` when it does not exist. */
function tryRealpath(candidate: string): string | undefined {
  try {
    return fs.realpathSync(candidate);
  } catch {
    return undefined;
  }
}

/**
 * Resolve a relative path against each configured root.
 *
 * MCP clients often run the server outside the workspace directory, so a path
 * such as `src/main.ts` must be tried under every root before it is reported
 * as missing. Containment is still enforced afterwards.
 */
function findUnderRoots(candidate: string, roots: RootSet): string | undefined {
  if (path.isAbsolute(candidate)) {
    return undefined;
  }
  for (const root of roots.roots) {
    const real = tryRealpath(path.resolve(root, candidate));
    if (real !== undefined && isWithin(root, real)) {
      return real;
    }
  }
  return undefined;
}

/** Render `real` relative to `root` with forward slashes. */
export function displayPath(real: string, root: string): string {
  const relative = path.relative(root, real);
  if (relative === '') {
    return '.';
  }
  return relative.split(path.sep).join('/');
}

/** Render an absolute path using forward slashes regardless of platform. */
export function toPosix(absolute: string): string {
  return absolute.split(path.sep).join('/');
}

/** True when two real paths are the same file, tolerating platform casing. */
export function isSameFile(left: string, right: string): boolean {
  try {
    return fs.realpathSync(left) === fs.realpathSync(right);
  } catch {
    return samePath(left, right);
  }
}
