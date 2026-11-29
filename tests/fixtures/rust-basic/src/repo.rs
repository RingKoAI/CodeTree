/// Stores orders.
pub struct OrderRepo {
    pub id: u64,
}

/// A placed order.
pub struct Order {
    pub id: u64,
}

/// A shopping cart.
pub struct Cart {
    pub items: Vec<Item>,
}

/// One cart line.
pub struct Item {
    pub name: String,
}
