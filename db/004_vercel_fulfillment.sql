ALTER TABLE menu_categories
  ADD COLUMN IF NOT EXISTS hidden boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS schedule_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS days jsonb,
  ADD COLUMN IF NOT EXISTS from_time text NOT NULL DEFAULT '00:00',
  ADD COLUMN IF NOT EXISTS to_time text NOT NULL DEFAULT '23:59';
ALTER TABLE restaurant_settings
  ADD COLUMN IF NOT EXISTS accepting boolean NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS accept_schedule jsonb;
ALTER TABLE menu_items ADD COLUMN IF NOT EXISTS i18n jsonb;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS table_number varchar(16);
CREATE TABLE IF NOT EXISTS option_groups (
 id text PRIMARY KEY, name text NOT NULL, min_select integer NOT NULL DEFAULT 0,
 max_select integer NOT NULL DEFAULT 1, position integer NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS options (
 id text PRIMARY KEY, group_id text NOT NULL, name text NOT NULL,
 price_cents integer NOT NULL DEFAULT 0, position integer NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS options_group_idx ON options(group_id);
CREATE TABLE IF NOT EXISTS item_option_groups (
 item_id text NOT NULL, group_id text NOT NULL, position integer NOT NULL DEFAULT 0,
 PRIMARY KEY(item_id,group_id)
);
CREATE INDEX IF NOT EXISTS iog_group_idx ON item_option_groups(group_id);
