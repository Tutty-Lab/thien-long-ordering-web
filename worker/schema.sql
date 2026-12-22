-- v1, empty SQLite database only. Applied atomically with catalog v1.
CREATE TABLE IF NOT EXISTS menu_items(id text PRIMARY KEY,name text NOT NULL,category text NOT NULL,description text NOT NULL DEFAULT '',image text NOT NULL DEFAULT '',price_cents integer NOT NULL CHECK(price_cents>0),sale_cents integer CHECK(sale_cents>0 AND sale_cents<=price_cents),available boolean NOT NULL DEFAULT true);
CREATE TABLE IF NOT EXISTS orders(id TEXT PRIMARY KEY,idempotency_key TEXT UNIQUE NOT NULL,request_hash text NOT NULL,customer_name text NOT NULL,phone text NOT NULL,address text NOT NULL,note text NOT NULL DEFAULT '',items TEXT NOT NULL,total_cents integer NOT NULL CHECK(total_cents>0),status text NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','PREPARING','READY','DONE','CANCELLED')),created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));
CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC);
CREATE TABLE IF NOT EXISTS rate_limits(key text PRIMARY KEY,hits integer NOT NULL,expires_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS menu_categories(name text PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 80));
CREATE TABLE IF NOT EXISTS restaurant_settings(id integer PRIMARY KEY CHECK(id=1),name text NOT NULL,address text NOT NULL,phone text NOT NULL DEFAULT '',preparation_minutes integer NOT NULL CHECK(preparation_minutes BETWEEN 5 AND 180));
INSERT INTO restaurant_settings(id,name,address,preparation_minutes) VALUES(1,'Thiên Long','Olgastraße 5, 89518 Heidenheim',20) ON CONFLICT DO NOTHING;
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
 days TEXT NOT NULL DEFAULT '[]',
 from_time text NOT NULL DEFAULT '00:00',
 to_time text NOT NULL DEFAULT '23:59',
 coupon text NOT NULL DEFAULT '',
 active boolean NOT NULL DEFAULT true,
 used integer NOT NULL DEFAULT 0,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS promotions_active_idx ON promotions(active);
ALTER TABLE orders ADD COLUMN discount_cents integer NOT NULL DEFAULT 0;
ALTER TABLE orders ADD COLUMN promotion_id text;
ALTER TABLE menu_categories
  ADD COLUMN hidden boolean NOT NULL DEFAULT false;
ALTER TABLE menu_categories ADD COLUMN schedule_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE menu_categories ADD COLUMN days TEXT;
ALTER TABLE menu_categories ADD COLUMN from_time text NOT NULL DEFAULT '00:00';
ALTER TABLE menu_categories ADD COLUMN to_time text NOT NULL DEFAULT '23:59';
ALTER TABLE restaurant_settings
  ADD COLUMN accepting boolean NOT NULL DEFAULT true;
ALTER TABLE restaurant_settings ADD COLUMN accept_schedule TEXT;
ALTER TABLE menu_items ADD COLUMN i18n TEXT;
ALTER TABLE orders ADD COLUMN table_number varchar(16);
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
CREATE TABLE IF NOT EXISTS media (
 id CHAR(36) PRIMARY KEY, filename VARCHAR(200) NOT NULL, mime VARCHAR(60) NOT NULL,
 bytes INT NOT NULL, width SMALLINT NOT NULL, height SMALLINT NOT NULL, alt TEXT NOT NULL,
 storage VARCHAR(8) NOT NULL DEFAULT 'db', data BLOB NOT NULL, created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_media_created_at ON media(created_at);
CREATE TABLE IF NOT EXISTS media_usage (
 media_id CHAR(36) NOT NULL, kind VARCHAR(32) NOT NULL, source_id VARCHAR(120) NOT NULL,
 PRIMARY KEY(media_id,kind,source_id), FOREIGN KEY(media_id) REFERENCES media(id)
);
CREATE TABLE IF NOT EXISTS reservation_settings (
 id INT PRIMARY KEY, reservations_enabled BOOLEAN NOT NULL DEFAULT FALSE,
 slot_minutes SMALLINT NOT NULL DEFAULT 30, max_party SMALLINT NOT NULL DEFAULT 10,
 lead_minutes INT NOT NULL DEFAULT 60, window_days SMALLINT NOT NULL DEFAULT 30,
 capacity_per_slot SMALLINT NULL, schedule TEXT NOT NULL
);
INSERT INTO reservation_settings(id,schedule) SELECT 1,'[[],[],[],[],[],[],[]]' WHERE NOT EXISTS (SELECT 1 FROM reservation_settings WHERE id=1);
CREATE TABLE IF NOT EXISTS reservations (
 id CHAR(36) PRIMARY KEY, idempotency_key CHAR(36) UNIQUE NOT NULL, request_hash CHAR(64) NOT NULL,
 name VARCHAR(120) NOT NULL, phone VARCHAR(30) NOT NULL, email VARCHAR(160), party_size SMALLINT NOT NULL CHECK(party_size BETWEEN 1 AND 30),
 reserved_at TEXT NOT NULL, note VARCHAR(500), status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','seated','cancelled','no_show')),
 source VARCHAR(20) NOT NULL DEFAULT 'web', created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS reservations_at ON reservations(reserved_at);
CREATE INDEX IF NOT EXISTS reservations_status ON reservations(status);
CREATE TABLE IF NOT EXISTS pages(
 id CHAR(36) PRIMARY KEY, slug VARCHAR(80) UNIQUE NOT NULL, title TEXT NOT NULL,
 seo_title TEXT, seo_description TEXT, status VARCHAR(16) NOT NULL DEFAULT 'draft',
 published TEXT, updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS page_blocks(
 id CHAR(36) PRIMARY KEY, page_id CHAR(36) NOT NULL, type VARCHAR(24) NOT NULL,
 sort INT NOT NULL, data TEXT NOT NULL, visible BOOLEAN DEFAULT TRUE,
 FOREIGN KEY(page_id) REFERENCES pages(id)
);
CREATE INDEX IF NOT EXISTS idx_page_blocks_page_id ON page_blocks(page_id,sort);
CREATE TABLE IF NOT EXISTS posts(
 id CHAR(36) PRIMARY KEY, slug VARCHAR(120) UNIQUE NOT NULL, title TEXT NOT NULL, excerpt TEXT NOT NULL, body TEXT NOT NULL,
 cover_media_id CHAR(36),status VARCHAR(16) NOT NULL DEFAULT 'draft',seo_title TEXT NOT NULL,seo_description TEXT NOT NULL,
 published_at TEXT,updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),FOREIGN KEY(cover_media_id) REFERENCES media(id)
);
CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status,published_at);
CREATE TABLE IF NOT EXISTS form_submissions(
 id CHAR(36) PRIMARY KEY, form VARCHAR(40) NOT NULL DEFAULT 'kontakt',
 name VARCHAR(120) NOT NULL,email VARCHAR(160),phone VARCHAR(30),message TEXT NOT NULL,meta TEXT,
 status VARCHAR(16) NOT NULL DEFAULT 'new' CHECK(status IN ('new','read','archived')),
 created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS idx_form_submissions_status ON form_submissions(status,created_at);
CREATE TABLE IF NOT EXISTS announcements(
 id CHAR(36) PRIMARY KEY,kind VARCHAR(10) NOT NULL CHECK(kind IN ('banner','popup')),
 content TEXT NOT NULL,media_id CHAR(36),active BOOLEAN NOT NULL DEFAULT TRUE,
 dismissible BOOLEAN NOT NULL DEFAULT TRUE,starts_at TEXT,ends_at TEXT,
 created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),FOREIGN KEY(media_id) REFERENCES media(id)
);
CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active,starts_at,ends_at);
