import { expect, test } from 'bun:test';
import path from 'node:path';

import { LIMITS } from '../src/config.js';
import { ToolError } from '../src/errors.js';
import { OutlineCache } from '../src/parse/cache.js';
import { GrammarLoader } from '../src/parse/loader.js';
import { OutlineService } from '../src/parse/parse-file.js';
import type { ToolContext } from '../src/tools/context.js';
import { runReadFile } from '../src/tools/file.js';
import { runOutline } from '../src/tools/outline.js';
import { runSearch } from '../src/tools/search.js';
import { createRootSet, resolveRequestedPath } from '../src/util/paths.js';

const FIXTURES = path.join(import.meta.dir, 'fixtures');

function contextFor(relativeRoot: string): ToolContext {
  const rootSet = createRootSet([path.join(FIXTURES, relativeRoot)]);
  const loader = new GrammarLoader();
  const cache = new OutlineCache();
  const service = new OutlineService(loader, cache);
  return {
    roots: rootSet,
    loader,
    cache,
    service,
    maxFileBytes: LIMITS.maxFileBytes,
    outputBudget: LIMITS.defaultOutlineChars,
  };
}

function textOf(result: Awaited<ReturnType<typeof runOutline>>): string {
  const block = result.content[0];
  return block !== undefined && block.type === 'text' ? block.text : '';
}

test('outline prints a tree with references for a single file', async () => {
  const context = contextFor('java-basic');
  const result = await runOutline(context, { path: 'src/main/java/com/acme/order/OrderService.java' });
  const text = textOf(result);
  expect(text).toContain('OrderService.java');
  expect(text).toContain('└─');
  expect(text).toContain('"Places orders."');
  expect(text).toContain('references (');
  expect(text).toContain('-> src/main/java/com/acme/base/BaseService.java');
});

test('outline expands directories to the requested depth', async () => {
  const context = contextFor('java-basic');
  const result = await runOutline(context, { path: 'src/main/java', depth: 3, symbols: false });
  const text = textOf(result);
  expect(text).toContain('com/');
  expect(text).toContain('OrderService.java');
  expect(text).toContain('11 files');
});

test('read_file returns numbered lines inside the requested range', async () => {
  const context = contextFor('java-basic');
  const result = await runReadFile(context, {
    path: 'src/main/java/com/acme/order/OrderService.java',
    start_line: 19,
    end_line: 21,
  });
  const text = textOf(result);
  expect(text).toContain('19 |     public Order place(Cart cart, List<Item> items) {');
  expect(text).toContain('20 |         CartValidator validator = new CartValidator();');
  expect(text).not.toContain('22 |');
});

test('read_file enforces the character budget', async () => {
  const context = contextFor('java-basic');
  const result = await runReadFile(context, {
    path: 'src/main/java/com/acme/order/OrderService.java',
    max_chars: LIMITS.minChars,
  });
  const text = textOf(result);
  expect(text).toContain('more line(s) not shown');
});

test('search finds declarations and source lines', async () => {
  const context = contextFor('java-basic');
  const symbols = await runSearch(context, { query: 'CartValidator' });
  expect(textOf(symbols)).toContain('CartValidator.java');

  const text = await runSearch(context, { query: 'validator.check', mode: 'text' });
  expect(textOf(text)).toContain('OrderService.java:21');
});

test('search rejects an invalid regular expression', async () => {
  const context = contextFor('java-basic');
  await expect(runSearch(context, { query: '([a-z', regex: true })).rejects.toBeInstanceOf(ToolError);
});

test('paths stay inside the configured root', () => {
  const roots = createRootSet([path.join(FIXTURES, 'java-basic')]);
  expect(() => resolveRequestedPath(path.join(FIXTURES, 'kotlin-basic'), roots, 'any')).toThrow(ToolError);
  expect(resolveRequestedPath('src/main/java/com/acme/order/Cart.java', roots, 'file')).toMatchObject({
    kind: 'file',
  });
});

test('cache invalidates entries whose fingerprint changed', () => {
  const cache = new OutlineCache();
  const outline = {
    path: '/x/A.java',
    language: 'java' as const,
    symbols: [],
    references: [],
    bytes: 10,
    lines: 1,
    syntaxErrors: 0,
    parsedAt: 1,
  };
  cache.set(outline, { mtimeMs: 1, size: 10 });
  expect(cache.get('/x/A.java', { mtimeMs: 1, size: 10 })).toBe(outline);
  expect(cache.get('/x/A.java', { mtimeMs: 2, size: 10 })).toBeUndefined();
  expect(cache.count).toBe(0);
});
