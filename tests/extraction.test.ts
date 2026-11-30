import { expect, test } from 'bun:test';

import { ReferenceSet } from '../src/parse/reference-set.js';
import { outlineFile, rows, resolvedReferences } from './helpers.js';

test('detailed references report when the per-file cap drops rows', () => {
  const set = new ReferenceSet(true);
  for (let index = 0; index < 5; index += 1) {
    set.add({ kind: 'call', name: `call${index}`, line: index + 1 });
  }
  const references = set.finish(2);
  expect(references).toHaveLength(2);
  expect(references.referencesTruncated).toBe(true);
  expect(references.referenceLimit).toBe(2);
  expect(references.totalReferences).toBe(5);
});

test('Java enum reports constants, fields and methods separately', async () => {
  const outline = await outlineFile('java-basic/src/main/java/com/acme/order/OrderStatus.java');
  expect(rows(outline.symbols)).toEqual([
    'enum OrderStatus',
    'constant NEW',
    'constant PAID',
    'constant SHIPPED',
    'field label',
    'constant MAX_LABEL',
    'method shipped',
  ]);
  const status = outline.symbols[0]!;
  expect(status.doc).toBe('Lifecycle of an order.');
  expect(status.visibility).toBe('public');
  expect(status.children?.[0]?.doc).toBe('Not paid yet.');
  expect(status.children?.[3]?.visibility).toBe('private');
  expect(status.children?.[5]?.doc).toBe('True once the order left the warehouse.');
});

test('Java multiple declarators and nested types stay in the tree', async () => {
  const outline = await outlineFile('java-basic/src/main/java/com/acme/order/OrderBatch.java');
  expect(rows(outline.symbols)).toEqual([
    'class OrderBatch',
    'field size',
    'field capacity',
    'class Cursor',
    'method hasNext',
    'constructor OrderBatch',
  ]);
  expect(outline.symbols[0]?.doc).toBe('Groups orders for processing.');
  const staticImport = outline.references.find((reference) => reference.name === 'NEW');
  expect(staticImport?.kind).toBe('import');
  expect(staticImport?.source).toBe('com.acme.order.OrderStatus');
});

test('Kotlin reports enum entries, objects, companions and aliased imports', async () => {
  const outline = await outlineFile('kotlin-basic/src/main/kotlin/com/acme/order/OrderEvents.kt');
  expect(rows(outline.symbols)).toEqual([
    'enum OrderEvent',
    'constant CREATED',
    'constant PAID',
    'method label',
    'object OrderHolder',
    'property repo',
    'class Builder',
    'method build',
    'class Manual',
    'constructor constructor',
    'class WithCompanion',
    'object Companion',
    'method create',
  ]);
  expect(outline.symbols[0]?.doc).toBe('Event kinds.');
  const alias = outline.references.find((reference) => reference.name === 'OrderRepo');
  expect(alias?.alias).toBe('Repo');
  expect(outline.references.find((reference) => reference.name === 'OrderService')?.kind).toBe('return');
});

test('TypeScript reports enums, aliases, namespaces, arrow functions and accessors', async () => {
  const outline = await outlineFile('ts-basic/src/domain.ts');
  expect(rows(outline.symbols)).toEqual([
    'enum State',
    'constant New',
    'constant Paid',
    'type OrderId',
    'namespace Store',
    'constant registry',
    'function open',
    'function make',
    'class Repo',
    'field cache',
    'getter size',
    'setter value',
  ]);
  expect(outline.symbols[0]?.doc).toBe('Order states.');
  expect(outline.symbols[1]?.doc).toBe('Identifier alias.');
  const imported = outline.references.find((reference) => reference.name === 'Order');
  expect(imported?.alias).toBe('OrderModel');
  expect(outline.references.find((reference) => reference.name === 'CartValidator')?.source).toBe('./order.js');
  expect(outline.references.find((reference) => reference.name === 'fs')?.source).toBe('node:fs');
});

test('Python reports docstrings, async methods, properties and class fields', async () => {
  const outline = await outlineFile('python-basic/app/report.py');
  expect(rows(outline.symbols)).toEqual([
    'constant DEFAULT_LIMIT',
    'class Reporter',
    'field limit',
    'constructor __init__',
    'method build',
    'getter count',
    'setter count',
  ]);
  expect(outline.symbols[1]?.doc).toBe('Builds reports.');
  expect(outline.symbols[1]?.children?.[3]?.doc).toBe('Property accessor.');
  const imports = outline.references.filter((reference) => reference.kind === 'import');
  expect(imports.map((reference) => `${reference.name}:${reference.source}`).sort()).toEqual([
    'Cart:app.models',
    'Order:app.models',
    'os:os',
  ]);
});

test('TypeScript references resolve to fixture files and local types', async () => {
  const outline = await outlineFile('ts-basic/src/domain.ts');
  const references = resolvedReferences(outline, 'ts-basic');
  expect(references.find((reference) => reference.name === 'Order')?.path).toBe('src/order.ts');
  expect(references.find((reference) => reference.name === 'CartValidator')?.path).toBe('src/order.ts');
  expect(references.find((reference) => reference.name === 'OrderId')?.path).toBe('src/domain.ts');
  expect(references.find((reference) => reference.name === 'fs')?.external).toBe(true);
});

test('duplicate references collapse to the strongest relationship', async () => {
  const outline = await outlineFile('java-basic/src/main/java/com/acme/order/OrderService.java');
  const orderRepo = outline.references.filter((reference) => reference.name === 'OrderRepo');
  expect(orderRepo).toHaveLength(1);
  expect(orderRepo[0]?.kind).toBe('import');
  expect(orderRepo[0]?.source).toBe('com.acme.repo.OrderRepo');
});
