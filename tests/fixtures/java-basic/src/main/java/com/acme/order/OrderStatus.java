package com.acme.order;

/** Lifecycle of an order. */
public enum OrderStatus {
    /** Not paid yet. */
    NEW,
    PAID,
    SHIPPED;

    private final String label = "order";
    static final int MAX_LABEL = 3;

    /** True once the order left the warehouse. */
    public boolean shipped() {
        return this == SHIPPED;
    }
}
