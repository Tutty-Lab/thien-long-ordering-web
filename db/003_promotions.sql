BEGIN;
CREATE TABLE IF NOT EXISTS promotions(
 id text PRIMARY KEY,
 name text NOT NULL,
 description text NOT NULL DEFAULT '',
 type text NOT NULL CHECK(type IN ('cart_percent','item_percent','cart_amount','free_delivery','bogo','free_item')),
 percent integer NOT NULL DEFAULT 0 CHECK(percent BETWEEN 0 AND 100),
 amount_cents integer NOT NULL DEFAULT 0 CHECK(amount_cents>=0),
 min_order_cents integer NOT NULL DEFAULT 0 CHECK(min_order_cents>=0),
 order_mode text NOT NULL DEFAULT 'any' CHECK(order_mode IN ('any','pickup','delivery')),
 customer text NOT NULL DEFAULT 'any' CHECK(customer IN ('any','new','returning')),
 once_per_customer boolean NOT NULL DEFAULT false,
 exclusive boolean NOT NULL DEFAULT false,
 display text NOT NULL DEFAULT 'always' CHECK(display IN ('always','limited','coupon_only')),
 days jsonb NOT NULL DEFAULT '[]'::jsonb,
 from_time text NOT NULL DEFAULT '00:00',
 to_time text NOT NULL DEFAULT '23:59',
 coupon text NOT NULL DEFAULT '',
 active boolean NOT NULL DEFAULT true,
 used integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS promotions_active_idx ON promotions(active);
ALTER TABLE orders ADD COLUMN IF NOT EXISTS discount_cents integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS promotion_id text;
COMMIT;
