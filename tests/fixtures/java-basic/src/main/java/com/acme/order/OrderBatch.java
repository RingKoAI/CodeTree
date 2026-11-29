package com.acme.order;

import static com.acme.order.OrderStatus.NEW;

/** Groups orders for processing. */
public class OrderBatch {
    private int size, capacity;

    /** Iterates a batch. */
    public static class Cursor {
        public boolean hasNext() {
            return false;
        }
    }

    public OrderBatch(int capacity) {
        this.capacity = capacity;
    }
}
