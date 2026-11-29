#include "order.h"
#include <stdio.h>

static void helper(void) {
    puts("x");
}

int place(Order *order, const Cart *cart) {
    (void)cart;
    return order->id;
}
