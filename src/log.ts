/**
 * stderr-only diagnostics.
 *
 * stdout carries the MCP stdio protocol, so nothing else may write there.
 */

import { ENV_DEBUG } from './config.js';

let debugEnabled = process.env[ENV_DEBUG] === '1';

export function setDebug(enabled: boolean): void {
  debugEnabled = enabled;
}

export function isDebug(): boolean {
  return debugEnabled;
}

function stamp(): string {
  return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

/** Emit an informational line to stderr when diagnostics are enabled. */
export function debug(message: string): void {
  if (debugEnabled) {
    process.stderr.write(`[*] ${stamp()}  ${message}\n`);
  }
}

/** Emit a warning that the operator should see even without diagnostics. */
export function warn(message: string): void {
  process.stderr.write(`[!] ${stamp()}  ${message}\n`);
}

/** Emit a fatal line to stderr; the caller decides the exit code. */
export function fatal(message: string): void {
  process.stderr.write(`[x] ${stamp()}  ${message}\n`);
}
