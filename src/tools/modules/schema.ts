/**
 * Shared argument schema for the module-level queries (`exports`, `imports`).
 */

import { z } from 'zod';

import { LIMITS } from '../../config.js';
import { ALL_SYMBOL_KINDS, LANGUAGE_IDS, type SymbolKind } from '../../model/outline.js';

const symbolKindSchema = z.enum(ALL_SYMBOL_KINDS as unknown as [SymbolKind, ...SymbolKind[]]);

export const moduleCommonSchema = {
  path: z
    .string()
    .max(4_096)
    .optional()
    .describe('File or directory to inspect, relative to a configured root. Defaults to the root.'),
  depth: z
    .number()
    .int()
    .min(LIMITS.minDepth)
    .max(LIMITS.maxDepth)
    .optional()
    .describe(`Directory levels to expand (default ${LIMITS.defaultDepth}).`),
  include: z.array(z.string().max(256)).max(32).optional().describe('Glob patterns files must match.'),
  exclude: z.array(z.string().max(256)).max(64).optional().describe('Glob patterns to exclude.'),
  languages: z
    .array(z.enum(LANGUAGE_IDS))
    .max(LANGUAGE_IDS.length)
    .optional()
    .describe('Restrict the query to these source languages.'),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Character budget for the result (default ${LIMITS.defaultSearchChars}).`),
} as const;

export const exportsInputSchema = {
  ...moduleCommonSchema,
  kinds: z
    .array(symbolKindSchema)
    .max(ALL_SYMBOL_KINDS.length)
    .optional()
    .describe('Keep only exported declarations of these kinds (default: every kind).'),
} as const;

export const importsInputSchema = {
  ...moduleCommonSchema,
  resolved: z
    .boolean()
    .optional()
    .describe('true: only imports with a workspace target; false: only unresolved imports.'),
  external: z
    .boolean()
    .optional()
    .describe('true: only external imports; false: only imports inside the workspace.'),
  include_reexports: z
    .boolean()
    .optional()
    .describe('Include `export … from` statements (default true); they are labelled `reexp`.'),
} as const;

export type ExportsArgs = z.infer<z.ZodObject<typeof exportsInputSchema>>;
export type ImportsArgs = z.infer<z.ZodObject<typeof importsInputSchema>>;
