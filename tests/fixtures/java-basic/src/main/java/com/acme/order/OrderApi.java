package com.acme.order;

/** Public order operations. */
public interface OrderApi {
    Order place(Cart cart);
}
