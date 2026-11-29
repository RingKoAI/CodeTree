import Foundation
import AcmeCore

/// Places orders.
public class OrderService: BaseService, OrderApi {
    private let repo: OrderRepo

    public init(repo: OrderRepo) {
        self.repo = repo
    }

    /// Writes the order.
    public func place(cart: Cart) -> Order {
        return Order(id: 0)
    }
}

/// An order state.
public enum Status {
    case open, closed
}
