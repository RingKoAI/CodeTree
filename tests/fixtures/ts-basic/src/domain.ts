import fs from 'node:fs';
import { Order as OrderModel } from './order.js';
export { CartValidator } from './order.js';

/** Order states. */
export enum State {
  New = 'new',
  Paid = 'paid',
}

/** Identifier alias. */
export type OrderId = string;

export namespace Store {
  export const registry: Map<string, OrderModel> = new Map();
  export function open(id: OrderId): OrderModel | undefined {
    return registry.get(id);
  }
}

export const make = (id: string): OrderId => id;

export class Repo {
  private cache: Map<string, OrderModel> = new Map();

  get size(): number {
    return this.cache.size;
  }

  set value(next: number) {
    this.cache.clear();
  }
}
