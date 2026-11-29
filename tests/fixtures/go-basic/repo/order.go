// Package repo holds the domain types.
package repo

// OrderRepo stores orders.
type OrderRepo struct {
	ID int
}

// Order is a placed order.
type Order struct {
	ID   int
	Repo *OrderRepo
}

// Cart is a shopping cart.
type Cart struct {
	Items []Item
}

// Item is one cart line.
type Item struct {
	Name string
}
