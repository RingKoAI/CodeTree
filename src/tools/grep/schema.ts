/**
 * `grep` tool input schema.
 */

import { z } from 'zod';

import { LIMITS } from '../../config.js';
import { LANGUAGE_IDS } from '../../model/outline.js';

const LANGUAGE_VALUES = LANGUAGE_IDS;

export const grepInputSchema = {
  pattern: z.string().min(1).max(512).describe('Text or regular expression to look for.'),
  path: z
    .string()
    .max(4_096)
    .optional()
    .describe('File or directory to search, relative to a configured root. Defaults to the root.'),
  regex: z
    .boolean()
    .optional()
    .describe('Treat pattern as an ECMAScript regular expression (default true). Set false for a literal string.'),
  case_sensitive: z.boolean().optional().describe('Match case-sensitively. Default true, like grep.'),
  word: z.boolean().optional().describe('Match whole words only.'),
  context: z
    .number()
    .int()
    .min(0)
    .max(LIMITS.maxContextLines)
    .optional()
    .describe(`Lines of context before and after each match (default 0, max ${LIMITS.maxContextLines}).`),
  max_count: z
    .number()
    .int()
    .min(1)
    .max(LIMITS.maxGrepMatches)
    .optional()
    .describe(`Stop after this many matching lines (default ${LIMITS.defaultGrepMatches}).`),
  files_with_matches: z
    .boolean()
    .optional()
    .describe('Print only the names of files containing a match, one per line.'),
  count: z.boolean().optional().describe('Print the number of matching lines per file.'),
  include: z.array(z.string().max(256)).max(32).optional().describe('Glob patterns files must match.'),
  exclude: z.array(z.string().max(256)).max(64).optional().describe('Glob patterns to exclude.'),
  include_hidden: z.boolean().optional().describe('Include hidden files and directories. Default false.'),
  languages: z
    .array(z.enum(LANGUAGE_VALUES))
    .max(LANGUAGE_VALUES.length)
    .optional()
    .describe('Restrict the search to these source languages.'),
  max_chars: z
    .number()
    .int()
    .min(LIMITS.minChars)
    .max(LIMITS.maxChars)
    .optional()
    .describe(`Character budget for the result (default ${LIMITS.defaultSearchChars}).`),
};

export type GrepArgs = z.infer<z.ZodObject<typeof grepInputSchema>>;
