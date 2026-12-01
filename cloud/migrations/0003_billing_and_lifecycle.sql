ALTER TABLE payments ADD COLUMN purpose TEXT NOT NULL DEFAULT 'topup';
ALTER TABLE payments ADD COLUMN order_id TEXT REFERENCES orders(id) ON DELETE SET NULL;
ALTER TABLE payments ADD COLUMN wallet_reserved_kopecks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN refunded_kopecks INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN refund_status TEXT;

ALTER TABLE subscriptions ADD COLUMN approved_retail_kopecks INTEGER;
ALTER TABLE subscriptions ADD COLUMN pending_retail_kopecks INTEGER;
ALTER TABLE subscriptions ADD COLUMN notice_7d_sent_for INTEGER;
ALTER TABLE subscriptions ADD COLUMN notice_24h_sent_for INTEGER;
ALTER TABLE subscriptions ADD COLUMN price_notice_for INTEGER;
ALTER TABLE subscriptions ADD COLUMN low_balance_notified_for INTEGER;
ALTER TABLE subscriptions ADD COLUMN suspended_notified_for INTEGER;

CREATE INDEX IF NOT EXISTS payments_order ON payments(order_id);
CREATE UNIQUE INDEX IF NOT EXISTS payments_active_order
  ON payments(order_id)
  WHERE order_id IS NOT NULL AND status IN ('pending', 'waiting_for_capture');

