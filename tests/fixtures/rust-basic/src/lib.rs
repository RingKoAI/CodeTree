//! Demo crate.

use crate::repo::Cart;
use crate::repo::Order;
use crate::repo::OrderRepo;
use std::fmt;

/// An order state.
pub enum Status {
    Open,
    Closed,
}

/// Places orders.
pub struct OrderService {
    repo: OrderRepo,
}

/// The public order API.
pub trait Service {
    fn place(&self, cart: Cart) -> Result<Order, Error>;
}

impl Order {
    pub fn new(cart: Cart) -> Self {
        Order { id: 0 }
    }
}

impl Service for OrderService {
    fn place(&self, cart: Cart) -> Result<Order, Error> {
        Ok(Order::new(cart))
    }
}

impl fmt::Display for OrderService {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        Ok(())
    }
}
