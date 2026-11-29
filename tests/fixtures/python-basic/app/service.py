from app.models import Cart, Order


class OrderService:
    """Places orders."""

    def place(self, cart: Cart) -> Order:
        return Order()
