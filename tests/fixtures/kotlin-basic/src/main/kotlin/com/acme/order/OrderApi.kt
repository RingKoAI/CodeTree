package com.acme.order

/** Public order operations. */
interface OrderApi {
    fun place(cart: Cart): Order
}
