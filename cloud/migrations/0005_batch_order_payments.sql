CREATE TABLE IF NOT EXISTS payment_orders (
  payment_id TEXT NOT NULL REFERENCES payments(id) ON DELETE CASCADE,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  retail_kopecks INTEGER NOT NULL,
  wallet_reserved_kopecks INTEGER NOT NULL DEFAULT 0,
  card_kopecks INTEGER NOT NULL,
  PRIMARY KEY (payment_id, order_id)
);

CREATE INDEX IF NOT EXISTS payment_orders_order ON payment_orders(order_id);

