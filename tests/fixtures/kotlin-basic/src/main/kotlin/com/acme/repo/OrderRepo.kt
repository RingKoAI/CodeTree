package com.acme.repo

import com.acme.order.Order

/** Stores orders. */
class OrderRepo {
    fun save(order: Order): Order = order
}
