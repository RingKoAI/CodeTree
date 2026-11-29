package com.acme.order

import com.acme.repo.OrderRepo as Repo

/** Event kinds. */
enum class OrderEvent {
    CREATED,
    PAID;

    fun label(): String = name
}

/** Holds the current service. */
object OrderHolder {
    val repo: Repo? = null

    /** Builds a service. */
    class Builder {
        fun build(): OrderService? = null
    }
}

class Manual(val id: String) {
    constructor(id: String, extra: Int) : this(id)
}

class WithCompanion {
    companion object {
        /** Creates the holder. */
        fun create(): WithCompanion = WithCompanion()
    }
}
