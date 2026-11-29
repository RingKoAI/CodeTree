import { expect, test } from 'bun:test';

import { languageForFile } from '../src/parse/registry.js';
import { runOutline } from '../src/tools/outline.js';
import { toolContextFor } from './helpers.js';

async function outlineText(root: string, file: string): Promise<string> {
  const context = toolContextFor(root);
  const result = await runOutline(context, {
    path: file,
    format: 'tree',
    references: true,
  });
  const block = result.content[0];
  return block !== undefined && block.type === 'text' ? block.text : '';
}

test('maps the documented extensions to languages', () => {
  expect(languageForFile('a.jsx')).toBe('javascript');
  expect(languageForFile('a.mjs')).toBe('javascript');
  expect(languageForFile('a.pyw')).toBe('python');
  expect(languageForFile('a.py3')).toBe('python');
  expect(languageForFile('a.d.ts')).toBe('typescript');
  expect(languageForFile('a.kt')).toBe('kotlin');
  expect(languageForFile('a.kts')).toBe('kotlin');
  expect(languageForFile('a.cc')).toBe('cpp');
  expect(languageForFile('a.h++')).toBe('cpp');
  expect(languageForFile('a.h')).toBe('c');
  expect(languageForFile('a.swift')).toBe('swift');
});

test('outlines Go types, interfaces and methods', async () => {
  const text = await outlineText('go-basic', 'order/service.go');
  expect(text).toContain('cls OrderService');
  expect(text).toContain('iface Service');
  expect(text).toContain('meth func (s *OrderService) Place');
  expect(text).toContain('field Repo *repo.OrderRepo');
  expect(text).toContain('repo/order.go');
  expect(text).toContain('"Place writes the order."');
});

test('outlines Rust structs, traits and impl methods', async () => {
  const text = await outlineText('rust-basic', 'src/lib.rs');
  expect(text).toContain('trait pub trait Service');
  expect(text).toContain('cls pub struct OrderService');
  expect(text).toContain('meth fn place(&self, cart: Cart)');
  expect(text).toContain('crate::repo::Cart');
  expect(text).toContain('src/repo.rs');
});

test('outlines C records and resolves quoted includes', async () => {
  const header = await outlineText('c-basic', 'include/order.h');
  expect(header).toContain('cls typedef struct Order');
  expect(header).toContain('enum enum Status');
  expect(header).toContain('fn int place(Order *order, const Cart *cart)');

  const source = await outlineText('c-basic', 'src/order.c');
  expect(source).toContain('fn static void helper(void)');
  expect(source).toContain('order.h order.h  -> include/order.h');
});

test('outlines C++ namespaces, classes and access sections', async () => {
  const text = await outlineText('cpp-basic', 'src/order.cpp');
  expect(text).toContain('ns namespace acme');
  expect(text).toContain('cls class OrderService : public BaseService, public OrderApi');
  expect(text).toContain('ctor OrderService(OrderRepo& repo)');
  expect(text).toContain('meth Order place(Cart cart, const std::vector<Item>& items)');
  expect(text).toContain('field OrderRepo& repo_');
  expect(text).toContain('fn int freeFunction(Cart cart)');
  expect(text).toContain('include/repo.hpp');
});

test('outlines Dart classes, constructors and package imports', async () => {
  const text = await outlineText('dart-basic', 'lib/order_service.dart');
  expect(text).toContain('cls class OrderService extends BaseService implements OrderApi');
  expect(text).toContain('ctor OrderService(this.repo)');
  expect(text).toContain('meth Future<Order> place(Cart cart, List<Item> items)');
  expect(text).toContain('enum Status');
  expect(text).toContain('package:acme/models.dart  -> lib/models.dart');
});

test('outlines Swift classes, protocols and package imports', async () => {
  const text = await outlineText('swift-basic', 'Sources/Acme/OrderService.swift');
  expect(text).toContain('cls public class OrderService: BaseService, OrderApi');
  expect(text).toContain('ctor public init(repo: OrderRepo)');
  expect(text).toContain('meth public func place(cart: Cart) -> Order');
  expect(text).toContain('cls public enum Status');
  expect(text).toContain('AcmeCore AcmeCore  -> Sources/AcmeCore/Base.swift');
});
