import { expect, test } from 'bun:test';

import { runExports } from '../src/tools/modules/exports.js';
import { runImports } from '../src/tools/modules/imports.js';
import { runUsages } from '../src/tools/modules/usages.js';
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

test('imports reports dynamic TypeScript imports and requires', async () => {
  const context = toolContextFor('ts-basic');
  const text = textOf(await runImports(context, { path: 'src/dynamic.ts' }));
  expect(text).toContain('(1 file · 2 imports)');
  expect(text).toContain(':2  dyn   order from "./order.js"  -> src/order.ts');
  expect(text).toContain(':7  dyn   order from "./order.js"  -> src/order.ts');

  const staticOnly = textOf(await runImports(context, { path: 'src/dynamic.ts', dynamic: false }));
  expect(staticOnly).toContain('(no imports)');
});

test('imports reports Python importlib and Java Class.forName as dynamic', async () => {
  const python = toolContextFor('python-basic');
  const pythonText = textOf(await runImports(python, { path: 'app/dynamic.py' }));
  expect(pythonText).toContain('dyn   models from "app.models"  -> app/models.py');

  const java = toolContextFor('java-basic');
  const javaText = textOf(
    await runImports(java, { path: 'src/main/java/com/acme/order/Dynamic.java' }),
  );
  expect(javaText).toContain('dyn   Order from "com.acme.order.Order"');
  expect(javaText).toContain('-> src/main/java/com/acme/order/Order.java');
});

test('imports reports C dlopen and Go plugin.Open as dynamic', async () => {
  const c = toolContextFor('c-basic');
  const cText = textOf(await runImports(c, { path: 'src/dynamic.c' }));
  expect(cText).toContain('dyn   libfoo.so from "libfoo.so"  (external)');

  const go = toolContextFor('go-basic');
  const goText = textOf(await runImports(go, { path: 'order/dynamic.go' }));
  expect(goText).toContain('dyn   plugin.so from "plugin.so"  (external)');
});

test('usages finds calls and type positions', async () => {
  const context = toolContextFor('ts-basic');
  const save = textOf(await runUsages(context, { name: 'save' }));
  expect(save).toContain('usages "save"');
  expect(save).toContain('call  return this.repo.save');
  expect(save).toContain('src/service.ts');

  const check = textOf(await runUsages(context, { name: 'check' }));
  expect(check).toContain('call  return this.repo.save(validator.check(cart) as Order);');

  const targeted = textOf(await runUsages(context, { name: 'Order', target: 'src/order.ts' }));
  expect(targeted).toContain('(1 file · 3 references)');
  expect(targeted).toContain('param Order');
  expect(targeted).toContain('-> src/order.ts');
});
