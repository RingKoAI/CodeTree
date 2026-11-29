"""Report helpers."""

import os
from app.models import Order as OrderModel, Cart

DEFAULT_LIMIT = 10


class Reporter:
    """Builds reports."""

    limit = DEFAULT_LIMIT

    def __init__(self, orders: list[OrderModel]) -> None:
        self.orders = orders

    async def build(self, cart: Cart) -> dict[str, int]:
        return {}

    @property
    def count(self) -> int:
        return len(self.orders)

    @count.setter
    def count(self, value: int) -> None:
        pass
