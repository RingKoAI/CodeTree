#ifndef ORDER_H
#define ORDER_H

typedef struct Order {
    int id;
    struct Cart *cart;
} Order;

enum Status { OPEN, CLOSED };

int place(Order *order, const Cart *cart);

#endif
