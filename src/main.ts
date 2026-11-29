#!/usr/bin/env node
/**
 * CodeTree MCP server entry point.
 *
 * Three modes:
 *   codetree                     serve the MCP protocol over stdio
 *   codetree --print <path>      print one outline tree (debugging / CLI use)
 *   codetree grep <pattern>      grep-style text search (CLI use)
 *
 * stdout carries either the MCP protocol or the printed output; diagnostics go to
 * stderr so a client never sees a stray log line on the protocol stream.
 */

import { grepOnce, printOnce } from './cli/commands.js';
import { createContext, defaultRootFor } from './cli/context.js';
import { HELP, parseArguments, type Options } from './cli/options.js';
import { SERVER_NAME, SERVER_VERSION } from './config.js';
import { toToolError } from './errors.js';
import { fatal, setDebug } from './log.js';
import { serve } from './server.js';
import type { ToolContext } from './tools/context.js';

async function main(): Promise<void> {
  let options: Options;
  try {
    options = parseArguments(process.argv.slice(2));
  } catch (error) {
    fatal(error instanceof Error ? error.message : 'invalid arguments');
    process.stderr.write(`\n${HELP}`);
    process.exitCode = 2;
    return;
  }
  setDebug(options.debug);

  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${SERVER_NAME} ${SERVER_VERSION}\n`);
    return;
  }

  if (options.print !== undefined && options.roots.length === 0) {
    options.roots = [defaultRootFor(options.print.target)];
  }

  let context: ToolContext;
  try {
    context = createContext(options);
  } catch (error) {
    fatal(toToolError(error).message);
    process.exitCode = 1;
    return;
  }

  if (options.print !== undefined) {
    await printOnce(context, options.print);
    return;
  }

  if (options.grep !== undefined) {
    await grepOnce(context, options.grep);
    return;
  }

  await serve(context);
}

main().catch((error: unknown) => {
  fatal(error instanceof Error ? error.message : 'unexpected error');
  process.exit(1);
});
