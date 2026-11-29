# CodeTree architecture

## Data flow

```
requested path
  -> paths.resolveRequestedPath      canonicalise, enforce roots, reject NUL/absolute escapes
  -> scan.walker.scanDirectory       bounded read-only walk, no symlinks
  -> parse.parse-file.OutlineService stat + cache + tree-sitter parse + extract
       -> parse.langs.<language>.{symbols,references}
            -> symbols (SymbolNode tree)
            -> references (Reference drafts, names as written)
  -> refs.project-index              workspace index, resolves paths
  -> render.{tree,json,references}   budgeted text or machine-readable output
  -> tools.{outline,file,search,grep,exports,imports,usages}  MCP result (text block) or structured error
```

## Modules

| Path | Responsibility |
|------|----------------|
| `src/main.ts` | Entry point: parse arguments, build the context, dispatch to CLI or server. |
| `src/server.ts` | MCP server registration (outline, read_file, search, grep, exports, imports, usages) and stdio transport. |
| `src/cli/options.ts` | Argument schema, help text, environment defaults, grep flags. |
| `src/cli/context.ts` | Tool context construction and default root selection. |
| `src/cli/commands.ts` | One-shot `--print` and `grep` commands. |
| `src/config.ts` | Every limit, default, environment variable name and required grammar list. |
| `src/model/outline.ts` | `SymbolNode`, `Reference`, `FileOutline`, and the kind enums shared by all layers. |
| `src/parse/loader.ts` | Lazy `web-tree-sitter` initialisation and WASM grammar lookup (override → env → `dist/grammars` → dependency). |
| `src/parse/cache.ts` | LRU cache keyed by absolute path and validated by mtime + size; entries hold only plain data. |
| `src/parse/parse-file.ts` | Stat, size and binary guards, cache lookup, parse, extract, tree disposal. |
| `src/parse/ast.ts` | Null-safe facade over tree-sitter nodes: children, fields, signatures, docs, modifiers, error counting. |
| `src/parse/extract.ts` | Extraction contract (`ExtractContext`, `ExtractionResult`, `Extractor`) and error counting. |
| `src/parse/reference-set.ts` | Builtin-type filters, type-identifier walking, reference collection and deduplication. |
| `src/parse/langs/*` | Per-language directories: `symbols.ts`, `references.ts`, and an `index.ts` entry point. |
| `src/refs/project-index/index.ts` | Class/package index, reference resolution, declared-name handling. |
| `src/refs/project-index/resolvers.ts` | Path rules, monorepo package and tsconfig alias resolution. |
| `src/render/tree.ts` | Unicode tree, per-file detail, footer statistics, character budget. |
| `src/render/references.ts` | Reference block, kind abbreviations, resolution markers. |
| `src/render/json.ts` | Stable machine-readable shape. |
| `src/scan/walker.ts` | Sorted, bounded traversal that records why a branch stopped. |
| `src/tools/outline.ts` | Outline handler, kind/language filters, reference resolution for single files. |
| `src/tools/file.ts` | Outline header plus numbered source lines within a range and budget. |
| `src/tools/search.ts` | Symbol and text search with literal or regex matching. |
| `src/tools/grep/index.ts` | Line-oriented grep: literal/regex, case, whole words, context, counts, files-with-matches. |
| `src/tools/grep/schema.ts` | Grep argument schema shared by the MCP tool and CLI. |
| `src/tools/grep/walker.ts` | Bounded text-file walker (READMEs, configs and source files). |
| `src/tools/grep/matcher.ts` | Pattern compilation and invalid-regex errors. |
| `src/tools/modules/index.ts` | `exports`, `imports` and `usages` entry points. |
| `src/tools/modules/target.ts` | Shared bounded file/outline loading for module queries. |
| `src/tools/modules/exports.ts` | Top-level exported declarations plus `via` re-exports. |
| `src/tools/modules/imports.ts` | Imports with resolved targets, `reexp`/`dyn` labels, filters and module grouping. |
| `src/tools/modules/usages.ts` | Reverse lookup: resolved type positions and name-matched call sites. |
| `src/util/paths.ts` | Realpath canonicalisation, root containment, root-relative fallback. |
| `src/util/fs.ts` | Size and binary checks for source reads. |
| `src/util/text.ts` | Whitespace, truncation, doc summarisation, line counting. |

## Invariants

- Nothing writes to the workspace; all filesystem access is read-only.
- Every path is canonicalised before it is opened, and the canonical path must be
  inside a configured root. Relative module targets are re-checked after
  `realpath`, so a symlink cannot smuggle a read outside the root.
- Output is always bounded: entry budget, character budget, scan file/dir limits
  and a wall-clock deadline. Truncation is reported, never silent.
- A parse failure never aborts an outline; the file row carries the reason.
- stdout is reserved for the MCP protocol; diagnostics go to stderr.

## Reference model

```ts
Reference {
  kind: 'import' | 'require' | 'extends' | 'implements' | 'field' | 'param' | 'return' | 'type' | 'new'
  name: string            // as written, e.g. OrderRepo
  source?: string         // module specifier or qualified name
  alias?: string          // import { A as B }
  line: number
  path?: string           // workspace-relative target when resolved
  external?: boolean      // outside the workspace (JDK, stdlib, node_modules)
}
```

Deduplication keeps one row per name, preferring the strongest relationship
(`import` > `require` > `extends` > `implements` > `new` > `field` > `param` >
`return` > `type`), so a class imported once and used in five signatures appears
once, with its import source preserved.
