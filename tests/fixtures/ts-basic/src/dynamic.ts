export async function loadOrder() {
  const module = await import('./order.js');
  return module.Order;
}

export function legacyOrder() {
  return require('./order.js');
}
