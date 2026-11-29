"""Dynamic imports used by the import tests."""
import importlib

from app.models import Order


def load_order():
    module = importlib.import_module("app.models")
    return module.Order


def legacy_order():
    module = __import__("app.models", fromlist=["Order"])
    return module.Order
