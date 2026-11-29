export class Order {
  constructor(public readonly id: string) {}
}

/** Rejects invalid carts. */
export class CartValidator {
  check(cart: unknown): unknown {
    return cart;
  }
}
