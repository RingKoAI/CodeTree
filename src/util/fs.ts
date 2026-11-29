/**
 * Bounded, read-only filesystem access for source files.
 *
 * Files are opened read-only, size-checked before reading, and rejected when
 * they look binary. Nothing here executes or writes.
 */

import fs from 'node:fs';

import { ToolError } from '../errors.js';
import { countLines } from './text.js';

const BINARY_SNIFF_BYTES = 8 * 1024;

export interface SourceFile {
  text: string;
  bytes: number;
  lines: number;
  mtimeMs: number;
}

/** Read a UTF-8 source file, enforcing the size and binary guards. */
export function readSourceFile(real: string, maxBytes: number): SourceFile {
  let stat: fs.Stats;
  try {
    stat = fs.statSync(real);
  } catch {
    throw new ToolError('IO_ERROR', `File is not readable: ${real}`);
  }
  if (!stat.isFile()) {
    throw new ToolError('NOT_A_FILE', `Path is not a file: ${real}`);
  }
  if (stat.size > maxBytes) {
    throw new ToolError(
      'FILE_TOO_LARGE',
      `File is ${stat.size} bytes, above the ${maxBytes} byte limit: ${real}`,
    );
  }

  let buffer: Buffer;
  try {
    buffer = fs.readFileSync(real);
  } catch {
    throw new ToolError('IO_ERROR', `File is not readable: ${real}`);
  }

  const sniffLength = Math.min(buffer.length, BINARY_SNIFF_BYTES);
  for (let index = 0; index < sniffLength; index += 1) {
    if (buffer[index] === 0) {
      throw new ToolError('BINARY_FILE', `File appears to be binary: ${real}`);
    }
  }

  const text = buffer.toString('utf8');
  return {
    text,
    bytes: stat.size,
    lines: countLines(text),
    mtimeMs: stat.mtimeMs,
  };
}
