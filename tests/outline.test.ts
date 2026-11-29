import { expect, test } from 'bun:test';

import { resolvedReferences, outlineFile } from './helpers.js';

test('loads the Java fixture with symbols and documentation', async () => {
  const outline = await outlineFile('java-basic/src/main/java/com/acme/order/OrderService.java');
  expect(outline.error).toBeUndefined();
  expect(outline.symbols).toHaveLength(1);
  const cls = outline.symbols[0]!;
  expect(cls.kind).toBe('class');
  expect(cls.doc).toBe('Places orders.');
  expect(cls.children?.map((child) => child.kind)).toEqual(['field', 'field', 'constructor', 'method']);
  expect(outline.references.some((reference) => reference.name === 'OrderRepo' && reference.kind === 'import')).toBe(true);
});

test('resolves Java imports to workspace files', async () => {
  const outline = await outlineFile('java-basic/src/main/java/com/acme/order/OrderService.java');
  const references = resolvedReferences(outline, 'java-basic');
  const base = references.find((reference) => reference.name === 'BaseService');
  expect(base?.path).toBe('src/main/java/com/acme/base/BaseService.java');
  expect(references.find((reference) => reference.name === 'OrderApi')?.path).toBe(
    'src/main/java/com/acme/order/OrderApi.java',
  );
  expect(references.find((reference) => reference.name === 'List')?.external).toBe(true);
});

test('resolves Kotlin imports and supertypes', async () => {
  const outline = await outlineFile('kotlin-basic/src/main/kotlin/com/acme/order/OrderService.kt');
  expect(outline.error).toBeUndefined();
  const references = resolvedReferences(outline, 'kotlin-basic');
  expect(references.find((reference) => reference.name === 'OrderRepo')?.path).toBe(
    'src/main/kotlin/com/acme/repo/OrderRepo.kt',
  );
  expect(references.find((reference) => reference.name === 'OrderApi')?.kind).toBe('implements');
});

test('resolves TypeScript relative imports across the .js to .ts mapping', async () => {
  const outline = await outlineFile('ts-basic/src/service.ts');
  expect(outline.symbols.map((symbol) => symbol.name)).toContain('OrderService');
  const references = resolvedReferences(outline, 'ts-basic');
  const order = references.find((reference) => reference.name === 'Order');
  expect(order?.path).toBe('src/order.ts');
  expect(references.find((reference) => reference.name === 'Base')?.kind).toBe('extends');
});

test('collects Python imports and type hints', async () => {
  const outline = await outlineFile('python-basic/app/service.py');
  const references = resolvedReferences(outline, 'python-basic');
  expect(references.find((reference) => reference.name === 'Order')?.kind).toBe('import');
  expect(references.find((reference) => reference.name === 'Cart')?.path).toBe('app/models.py');
});
