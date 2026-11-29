/// Stores orders.
class OrderRepo {
  final int id;

  OrderRepo(this.id);
}

/// A placed order.
class Order {
  final int id;

  Order(this.id);
}

/// A shopping cart.
class Cart {
  final List<Item> items;

  Cart(this.items);
}

/// One cart line.
class Item {
  final String name;

  Item(this.name);
}
