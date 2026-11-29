import { expect, test } from 'bun:test';

import { runExports } from '../src/tools/modules/exports.js';
import { runImports } from '../src/tools/modules/imports.js';
import { toolContextFor } from './helpers.js';

function textOf(result: { content: Array<{ type: string; text?: string }> }): string {
  const block = result.content[0];
  return block !== undefined && block.type === 'text' ? (block.text ?? '') : '';
}

test('exports lists only top-level exported declarations', async () => {
  const context = toolContextFor('ts-basic');
  const text = textOf(await runExports(context, { path: 'src/domain.ts' }));
  expect(text).toContain('exports  (1 file · 5 symbols)');
  expect(text).toContain(':6  enum      State');
  expect(text).toContain(':12  type      OrderId');
  expect(text).toContain(':14  namespace Store');
  expect(text).toContain(':21  function  make');
  expect(text).toContain(':23  class     Repo');
  expect(text).not.toContain('CartValidator');
  expect(text).not.toContain('cache');
});

test('exports supports kind filters and directory depth', async () => {
  const context = toolContextFor('ts-basic');
  const classes = textOf(await runExports(context, { path: 'src', kinds: ['class'] }));
  expect(classes).toContain('(3 files · 4 symbols)');
  expect(classes).toContain('src/domain.ts');
  expect(classes).toContain('src/order.ts');
  expect(classes).toContain('src/service.ts');
  expect(classes).not.toContain('enum      State');
});

test('imports lists specifiers and resolved targets', async () => {
  const context = toolContextFor('ts-basic');
  const text = textOf(await runImports(context, { path: 'src/domain.ts' }));
  expect(text).toContain('imports  (1 file · 3 imports)');
  expect(text).toContain('imp   fs from "node:fs"  (external)');
  expect(text).toContain('imp   Order as OrderModel from "./order.js"  -> src/order.ts');
  expect(text).toContain('reexp CartValidator from "./order.js"  -> src/order.ts');
});

test('imports supports resolved and external filters', async () => {
  const context = toolContextFor('ts-basic');
  const resolved = textOf(await runImports(context, { path: 'src/domain.ts', resolved: true }));
  expect(resolved).toContain('2 imports');
  expect(resolved).not.toContain('node:fs');

  const external = textOf(await runImports(context, { path: 'src/domain.ts', external: true }));
  expect(external).toContain('1 import');
  expect(external).toContain('node:fs');

  const noReexports = textOf(await runImports(context, { path: 'src/domain.ts', include_reexports: false }));
  expect(noReexports).not.toContain('reexp');
});
