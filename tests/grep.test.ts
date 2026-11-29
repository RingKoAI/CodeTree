import { expect, test } from 'bun:test';

import { ToolError } from '../src/errors.js';
import { runGrep } from '../src/tools/grep/index.js';
import { toolContextFor } from './helpers.js';

function textOf(result: Awaited<ReturnType<typeof runGrep>>): string {
  const block = result.content[0];
  return block !== undefined && block.type === 'text' ? block.text : '';
}

test('grep prints path:line: text for regex matches', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'place' }));
  expect(text).toContain('OrderService.java:19:     public Order place(Cart cart, List<Item> items) {');
  expect(text).toContain('OrderApi.java:5:     Order place(Cart cart);');
  expect(text).toContain('3 matches');
});

test('grep supports case-insensitive whole-word matching', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(
    await runGrep(context, { pattern: 'place', case_sensitive: false, word: true }),
  );
  // "Places orders." and "A placed order." must not match a whole word "place".
  expect(text).toContain('OrderApi.java:5');
  expect(text).toContain('OrderService.java:19');
  expect(text).not.toContain('Order.java:3');
  expect(text).not.toContain('OrderService.java:9');
});

test('grep emits context lines with the grep separator', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'public Order place', context: 1 }));
  expect(text).toContain('OrderService.java-18-     /** Validates the cart, then writes the order. */');
  expect(text).toContain('OrderService.java:19:');
  expect(text).toContain('OrderService.java-20-         CartValidator validator = new CartValidator();');
});

test('grep files-with-matches prints paths only', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'Cart', files_with_matches: true }));
  const rows = text.split('\n').filter((line) => line.length > 0 && line.startsWith('src/'));
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.every((row) => row.endsWith('.java'))).toBe(true);
  expect(text).toContain('4 files with matches');
});

test('grep count prints per-file matching-line counts', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'Order', count: true, path: 'src/main/java/com/acme/order' }));
  expect(text).toContain('OrderService.java:5');
  expect(text).not.toContain('OrderService.java:5:');
});

test('grep treats the pattern literally when regex is disabled', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'place(', regex: false }));
  expect(text).toContain('2 matches');
  await expect(runGrep(context, { pattern: 'place(' })).rejects.toBeInstanceOf(ToolError);
});

test('grep honours include globs and max_count', async () => {
  const context = toolContextFor('java-basic');
  const only = textOf(
    await runGrep(context, { pattern: 'Order', include: ['**/OrderService.java'] }),
  );
  expect(only).toContain('OrderService.java');
  expect(only).not.toContain('OrderApi.java');

  const limited = textOf(await runGrep(context, { pattern: 'Order', max_count: 1 }));
  expect(limited).toContain('stopped at 1 match');
});

test('grep reports no matches', async () => {
  const context = toolContextFor('java-basic');
  const text = textOf(await runGrep(context, { pattern: 'zzzz-not-there' }));
  expect(text).toContain('(no matches)');
});
