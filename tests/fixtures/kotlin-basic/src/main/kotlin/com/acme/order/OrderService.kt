package com.acme.order

import com.acme.base.BaseService
import com.acme.repo.OrderRepo

/** Places orders. */
class OrderService(
    private val repo: OrderRepo,
) : BaseService(), OrderApi {
    /** Validates the cart, then writes the order. */
    fun place(cart: Cart): Order {
        val validator = CartValidator()
        return repo.save(validator.check(cart))
    }
}
