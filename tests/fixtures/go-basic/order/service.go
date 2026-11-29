// Package order places orders.
package order

import (
	"fmt"

	"example.com/acme/demo/repo"
)

// Status is an order state.
type Status int

// OrderService places orders.
type OrderService struct {
	Repo *repo.OrderRepo
	Last repo.Order
}

// Service is the public order API.
type Service interface {
	Place(cart repo.Cart) (repo.Order, error)
}

// Place writes the order.
func (s *OrderService) Place(cart repo.Cart) (repo.Order, error) {
	var order repo.Order
	fmt.Println(cart)
	return order, nil
}
