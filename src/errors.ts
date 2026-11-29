/**
 * Structured, agent-facing errors.
 *
 * A tool failure must tell the caller what to change, never leak a stack trace
 * or an opaque Node.js error code.
 */

export type ErrorCode =
  | 'INVALID_ARGUMENT'
  | 'PATH_NOT_FOUND'
  | 'PATH_OUTSIDE_ROOT'
  | 'NOT_A_DIRECTORY'
  | 'NOT_A_FILE'
  | 'FILE_TOO_LARGE'
  | 'BINARY_FILE'
  | 'UNSUPPORTED_LANGUAGE'
  | 'GRAMMAR_UNAVAILABLE'
  | 'PARSE_FAILED'
  | 'IO_ERROR'
  | 'LIMIT_EXCEEDED'
  | 'INTERNAL';

export class ToolError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = 'ToolError';
    this.code = code;
  }
}

/** True when `value` is a Node.js system error with a string `code`. */
export function isNodeError(value: unknown): value is NodeJS.ErrnoException {
  return value instanceof Error && 'code' in value;
}

/** Convert an arbitrary thrown value into a ToolError with a safe message. */
export function toToolError(value: unknown): ToolError {
  if (value instanceof ToolError) {
    return value;
  }
  if (isNodeError(value)) {
    switch (value.code) {
      case 'ENOENT':
        return new ToolError('PATH_NOT_FOUND', 'The path does not exist.');
      case 'EACCES':
      case 'EPERM':
        return new ToolError('IO_ERROR', 'The path is not readable with the current permissions.');
      case 'EISDIR':
        return new ToolError('NOT_A_FILE', 'The path is a directory, not a file.');
      case 'ENOTDIR':
        return new ToolError('NOT_A_DIRECTORY', 'The path is not a directory.');
      case 'ENAMETOOLONG':
        return new ToolError('INVALID_ARGUMENT', 'The path is too long.');
      default:
        return new ToolError('IO_ERROR', `Filesystem error (${value.code}).`);
    }
  }
  if (value instanceof Error) {
    return new ToolError('INTERNAL', value.message || 'Unexpected internal error.');
  }
  return new ToolError('INTERNAL', 'Unexpected internal error.');
}

/** Render a failure as a single actionable line for MCP tool results. */
export function formatToolError(error: ToolError): string {
  return `error [${error.code}]: ${error.message}`;
}
