#include "repo.hpp"
#include <vector>

namespace acme {

class OrderService : public BaseService, public OrderApi {
public:
    OrderService(OrderRepo& repo);
    Order place(Cart cart, const std::vector<Item>& items) override;

private:
    OrderRepo& repo_;
};

int freeFunction(Cart cart);

}
