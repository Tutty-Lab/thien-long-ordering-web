CREATE TABLE IF NOT EXISTS menu_items(
 id VARCHAR(60) PRIMARY KEY,
 name VARCHAR(200) NOT NULL,
 category VARCHAR(80) NOT NULL,
 description TEXT NOT NULL,
 image MEDIUMTEXT NOT NULL,
 price_cents INT NOT NULL,
 sale_cents INT NULL,
 available TINYINT(1) NOT NULL DEFAULT 1,
 CONSTRAINT menu_items_price_chk CHECK(price_cents>0),
 CONSTRAINT menu_items_sale_chk CHECK(sale_cents IS NULL OR (sale_cents>0 AND sale_cents<=price_cents))
);
CREATE TABLE IF NOT EXISTS orders(
 id CHAR(36) PRIMARY KEY,
 idempotency_key CHAR(36) NOT NULL UNIQUE,
 request_hash VARCHAR(64) NOT NULL,
 customer_name VARCHAR(200) NOT NULL,
 phone VARCHAR(40) NOT NULL,
 address VARCHAR(400) NOT NULL,
 note VARCHAR(600) NOT NULL,
 items JSON NOT NULL,
 total_cents INT NOT NULL,
 discount_cents INT NOT NULL DEFAULT 0,
 promotion_id VARCHAR(60) NULL,
 status VARCHAR(20) NOT NULL DEFAULT 'NEW',
 created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
 KEY orders_created_idx (created_at),
 CONSTRAINT orders_total_chk CHECK(total_cents>0),
 CONSTRAINT orders_status_chk CHECK(status IN ('NEW','PREPARING','READY','DONE','CANCELLED'))
);
CREATE TABLE IF NOT EXISTS rate_limits(
 `key` VARCHAR(64) PRIMARY KEY,
 hits INT NOT NULL,
 expires_at DATETIME NOT NULL
);
