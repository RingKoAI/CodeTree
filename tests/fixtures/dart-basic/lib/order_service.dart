import 'dart:async';

import 'package:acme/models.dart';

/// Places orders.
class OrderService extends BaseService implements OrderApi {
  final OrderRepo repo;

  OrderService(this.repo);

  /// Writes the order.
  @override
  Future<Order> place(Cart cart, List<Item> items) async {
    return Order(0);
  }
}

/// An order state.
enum Status { open, closed }
