package com.acme.clock;

/** Supplies the current time. */
public class Clock {
    public long now() {
        return System.currentTimeMillis();
    }
}
