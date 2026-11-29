/**
 * MCP server wiring: tool registration and stdio transport.
 */

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';

import { SERVER_NAME, SERVER_VERSION } from './config.js';
import { debug, warn } from './log.js';
import type { ToolContext } from './tools/context.js';
import { readFileInputSchema, runReadFile } from './tools/file.js';
import { grepInputSchema, runGrep } from './tools/grep/index.js';
import { exportsInputSchema, importsInputSchema, runExports, runImports, runUsages, usagesInputSchema } from './tools/modules/index.js';
import { outlineInputSchema, runOutline } from './tools/outline.js';
import { errorResult } from './tools/result.js';
import { runSearch, searchInputSchema } from './tools/search.js';

export async function serve(context: ToolContext): Promise<void> {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    {
      instructions:
        'codetree renders source code as an implementation tree. Call "outline" first: each row is one class, function, method or field with its line range, visibility and a one-sentence purpose from the doc comment, and a single-file outline also lists the resolved references (imports, supertypes, field/parameter types). Use "exports" to list only the declarations a file or directory exposes, "imports" to list imports with their resolved targets, "usages" to find where a symbol is referenced or called, "read_file" with start_line/end_line to read one implementation, "search" to find a declaration, or "grep" to search text lines with grep-style flags.',
    },
  );

  server.registerTool(
    'outline',
    {
      title: 'Code outline tree',
      description:
        'Render a code outline tree for a directory or a file. Each row is one implementation with doc-comment purpose, line range and visibility. Single-file outlines append the resolved reference list (imports, extends/implements, field, parameter, return and new types), showing which classes the file depends on.',
      inputSchema: outlineInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runOutline(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'read_file',
    {
      title: 'Read file with outline',
      description:
        'Read a source file with line numbers, prefixed by its symbol outline. Use after "outline" to inspect one implementation; pass start_line/end_line from the outline to keep the result small.',
      inputSchema: readFileInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runReadFile(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'search',
    {
      title: 'Search declarations or text',
      description:
        'Search declarations by name, signature or documentation (default), or search source text. Symbol results carry the declaration row with file:line and purpose; text results carry matching lines. Use it to locate a class or function before outlining its file.',
      inputSchema: searchInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runSearch(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'grep',
    {
      title: 'Grep text lines',
      description:
        'Search text lines with grep-style output (`path:line: text`). Supports literal or regex patterns, case sensitivity, whole words, context lines, per-file counts and files-with-matches; unlike "search" it walks every readable text file, not just supported source code.',
      inputSchema: grepInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runGrep(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'exports',
    {
      title: 'Exported declarations',
      description:
        'List the declarations a file or directory exports, one row per top-level symbol with line, kind, name, signature and purpose. Supports directory depth, include/exclude globs, language and kind filters. Use "imports" for `export … from` re-exports.',
      inputSchema: exportsInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runExports(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'imports',
    {
      title: 'Imports and targets',
      description:
        'List what a file or directory imports, with the specifier as written and the workspace file it resolves to; external modules are marked. `export … from` statements are labelled `reexp`; runtime edges are labelled `dyn`. Filters: resolved, external, dynamic, include_reexports.',
      inputSchema: importsInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runImports(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  server.registerTool(
    'usages',
    {
      title: 'Find usages',
      description:
        'Find references to a symbol name across the workspace: type positions resolved through the import table and workspace index, call sites matched by name, and optionally import statements. Use `target` to restrict resolved references to one file. Read-only and bounded by the same deadline as the other tools.',
      inputSchema: usagesInputSchema,
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async (args) => {
      try {
        return await runUsages(context, args);
      } catch (error) {
        return errorResult(error);
      }
    },
  );

  const missing = context.loader.missingGrammars();
  if (missing.length > 0) {
    warn(
      `missing grammars: ${missing.join(', ')}. Searched: ${context.loader.searchDirectories().join(', ')}. ` +
        'Run "pnpm build" or set CODETREE_GRAMMAR_DIR.',
    );
  }

  const transport = new StdioServerTransport();
  await server.connect(transport);
  debug(`${SERVER_NAME} ${SERVER_VERSION} serving on stdio, roots: ${context.roots.roots.join(', ')}`);

  void context.loader.warmup().catch(() => {
    // Warmup failures are reported by the tool that needs the grammar.
  });

  const shutdown = (): void => {
    void server.close().finally(() => {
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}
