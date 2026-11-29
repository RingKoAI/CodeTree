package com.acme.order;

import com.acme.base.BaseService;
import com.acme.clock.Clock;
import com.acme.repo.OrderRepo;
import java.util.List;

/** Places orders. */
public class OrderService extends BaseService implements OrderApi {
    private final OrderRepo repo;
    private final Clock clock;

    public OrderService(OrderRepo repo, Clock clock) {
        this.repo = repo;
        this.clock = clock;
    }

    /** Validates the cart, then writes the order. */
    public Order place(Cart cart, List<Item> items) {
        CartValidator validator = new CartValidator();
        return repo.save(validator.check(cart));
    }
}
