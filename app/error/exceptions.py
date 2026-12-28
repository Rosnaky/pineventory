class DatabaseNotInitializedError(Exception):
    def __init__(self, message="Database connection pool is not initialized"):
        self.message = message
        super().__init__(self.message)


class ItemNotFoundError(ValueError):
    def __init__(self, item_id: int):
        self.item_id = item_id
        super().__init__(f"Item {item_id} no longer exists")


class ItemInUseError(ValueError):
    def __init__(self, item_name: str, count: int):
        super().__init__(
            f"Cannot delete {item_name}: it has {count} active checkout(s). "
            "Return them first."
        )


class QuantityConflictError(ValueError):
    def __init__(self, new_total: int, checked_out: int):
        super().__init__(
            f"Cannot set total to {new_total}. There are {checked_out} items currently checked out."
        )
