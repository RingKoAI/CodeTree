/**
 * MCP result helpers.
 *
 * Every failure is rendered as actionable text with a stable error code; stack
 * traces and absolute system errors are never forwarded to the caller.
 */

import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

import { formatToolError, toToolError } from '../errors.js';

export function textResult(text: string): CallToolResult {
  return {
    content: [{ type: 'text', text }],
  };
}

export function errorResult(error: unknown): CallToolResult {
  const toolError = toToolError(error);
  return {
    content: [{ type: 'text', text: formatToolError(toolError) }],
    isError: true,
  };
}
