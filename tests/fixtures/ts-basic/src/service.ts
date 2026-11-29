import { Order, CartValidator } from './order.js';

/** Stores orders. */
export interface OrderRepo {
  save(order: Order): Order;
}

/** Places orders. */
export class OrderService extends Base implements Api {
  constructor(private readonly repo: OrderRepo) {
    super();
  }

  /** Validates the cart, then writes the order. */
  async place(cart: unknown): Promise<Order> {
    const validator = new CartValidator();
    return this.repo.save(validator.check(cart) as Order);
  }
}
