import { AsyncLocalStorage } from 'node:async_hooks';
import { Buffer } from 'node:buffer';
import catalog from '../db/seed/catalog.json';
import optionData from '../db/seed/options.json';
import schema from './schema.sql';

// Seed/refresh the full menu from the generated catalog: items (with i18n), categories and
// option groups. Idempotent — upserts items and rebuilds option groups, so it is safe to run
// both on a fresh install (v1) and as a catch-up migration (v4) over an older partial seed.
function seedMenu(db: SqlStorage) {
  for (const item of catalog) {
    db.exec(
      'INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,i18n) VALUES(?,?,?,?,?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET name=excluded.name,category=excluded.category,description=excluded.description,' +
      'price_cents=excluded.price_cents,sale_cents=excluded.sale_cents,i18n=excluded.i18n',
      item.id, item.name, item.category, item.description, item.image, item.price_cents, item.sale_cents,
      JSON.stringify(item.i18n));
  }
  db.exec('INSERT OR IGNORE INTO menu_categories(name) SELECT DISTINCT category FROM menu_items');
  for (const g of optionData.groups) {
    db.exec('DELETE FROM options WHERE group_id=?', g.id);
    db.exec('INSERT INTO option_groups(id,name,min_select,max_select,position) VALUES(?,?,?,?,?) ' +
      'ON CONFLICT(id) DO UPDATE SET name=excluded.name,min_select=excluded.min_select,max_select=excluded.max_select,position=excluded.position',
      g.id, g.name, g.min_select, g.max_select, g.position);
  }
  for (const o of optionData.options) {
    db.exec('INSERT INTO options(id,group_id,name,price_cents,position) VALUES(?,?,?,?,?)',
      o.id, o.group_id, o.name, o.price_cents, o.position);
  }
  for (const lk of optionData.links) {
    db.exec('INSERT OR IGNORE INTO item_option_groups(item_id,group_id,position) VALUES(?,?,?)',
      lk.item_id, lk.group_id, lk.position);
  }
}

// Rebuild a table that other tables point to. DROP counts every row pointing at it as broken, and SQLite takes that
// back only when the rows return to a table of the same name. Renaming a filled copy into place does not count: the
// commit then fails and the whole upgrade is undone. So the rows wait in a plain copy and move back.
function rebuildParent(db: SqlStorage, table: string, create: string, columns: string) {
  db.exec(`CREATE TABLE ${table}_old AS SELECT ${columns} FROM ${table}`);
  db.exec(`DROP TABLE ${table}`);
  db.exec(create);
  db.exec(`INSERT INTO ${table}(${columns}) SELECT ${columns} FROM ${table}_old`);
  db.exec(`DROP TABLE ${table}_old`);
}

const active = new AsyncLocalStorage<DurableObjectStorage>();
export function initialize(storage: DurableObjectStorage) {
  const db = storage.sql;
  storage.transactionSync(() => {
    db.exec('CREATE TABLE IF NOT EXISTS migrations(version INTEGER PRIMARY KEY)');
    const version = Number(db.exec('SELECT COALESCE(MAX(version),0) AS version FROM migrations').one().version);
    if (version < 1) {
      db.exec(schema);
      seedMenu(db);
      db.exec('INSERT INTO migrations VALUES (1)');
    }
    if (version < 2) {
      // Keep the pre-launch pause when admin is first activated. Subsequent settings are operator-owned.
      db.exec('UPDATE restaurant_settings SET accepting=0 WHERE id=1');
      db.exec('INSERT INTO migrations VALUES (2)');
    }
    if (version < 3) {
      db.exec('CREATE TABLE IF NOT EXISTS admin_credentials (id INTEGER PRIMARY KEY CHECK(id=1),salt TEXT NOT NULL,password_hash TEXT NOT NULL)');
      db.exec('INSERT INTO migrations VALUES (3)');
    }
    if (version < 4) {
      // Replace the earlier partial/demo seed with the full real menu (348 items + i18n + options).
      // Remove leftover demo items (numeric ids) that are not part of the real catalog.
      db.exec("DELETE FROM menu_items WHERE id NOT LIKE '%-%'");
      seedMenu(db);
      db.exec('INSERT INTO migrations VALUES (4)');
    }
    if (version < 5) {
      // Holiday-closure banner carried over from the previous website (Weihnachten + Silvester/Neujahr).
      // Fixed id → idempotent; dismissible; auto-expires after New Year via ends_at.
      const content = JSON.stringify({
        title: { de: 'Feiertage', vi: 'Nghỉ lễ', en: 'Holiday closure' },
        body: {
          de: 'Vom 24.–25.12.2026 (Weihnachten) und 31.12.2026–01.01.2027 (Silvester/Neujahr) bleibt unser Restaurant geschlossen. An diesen Tagen nehmen wir keine Online-Bestellungen an.',
          vi: 'Nhà hàng đóng cửa ngày 24–25.12.2026 (Giáng sinh) và 31.12.2026–01.01.2027 (Giao thừa/Năm mới). Những ngày này không nhận đặt hàng online.',
          en: 'We are closed 24–25 Dec 2026 (Christmas) and 31 Dec 2026 – 1 Jan 2027 (New Year). No online orders on these days.',
        },
        ctaLabel: {},
        ctaHref: '',
      });
      db.exec(
        'INSERT OR IGNORE INTO announcements(id,kind,content,media_id,active,dismissible,starts_at,ends_at) VALUES(?,?,?,?,?,?,?,?)',
        'b0000000-0000-4000-8000-000000000001', 'banner', content, null, 1, 1, null, '2027-01-02T00:00:00.000Z');
      db.exec('INSERT INTO migrations VALUES (5)');
    }
    if (version < 6) {
      // Refresh per-category dish photos (previously the logo placeholder). seedMenu upserts image.
      seedMenu(db);
      db.exec('INSERT INTO migrations VALUES (6)');
    }
    if (version < 7) {
      // Remove the earlier Codex seed's items (ids like "fb-...") that the real catalog replaces,
      // then drop any category/option rows left without an item. The real catalog uses "<cat>-NNN" ids.
      db.exec("DELETE FROM menu_items WHERE id LIKE 'fb-%'");
      db.exec('DELETE FROM menu_categories WHERE name NOT IN (SELECT DISTINCT category FROM menu_items)');
      db.exec('DELETE FROM item_option_groups WHERE item_id NOT IN (SELECT id FROM menu_items)');
      db.exec('DELETE FROM options WHERE group_id NOT IN (SELECT group_id FROM item_option_groups)');
      db.exec('DELETE FROM option_groups WHERE id NOT IN (SELECT group_id FROM item_option_groups)');
      seedMenu(db);
      db.exec('INSERT INTO migrations VALUES (7)');
    }
    if (version < 8) {
      // --- Multi-tenant foundation (Phase 0) + settable dish spice ---
      // Additive and backfilled to a default tenant, so existing single-tenant queries keep working.
      db.exec("CREATE TABLE IF NOT EXISTS tenants(id TEXT PRIMARY KEY,slug TEXT UNIQUE NOT NULL,name TEXT NOT NULL," +
        "domain TEXT,branding TEXT NOT NULL DEFAULT '{}',settings TEXT NOT NULL DEFAULT '{}'," +
        "active INTEGER NOT NULL DEFAULT 1,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))");
      db.exec("INSERT OR IGNORE INTO tenants(id,slug,name) VALUES(?,?,?)",
        't0000000-0000-4000-8000-000000000001', 'thien-long', 'Thiên Long');
      // Settable spice level 0..3 per dish (0 = none).
      db.exec('ALTER TABLE menu_items ADD COLUMN spice INTEGER NOT NULL DEFAULT 0');
      // Per-tenant ownership on each shop-scoped table (nullable now; backfilled; enforced in Phase 1).
      for (const t of ['menu_items','orders','promotions','menu_categories','option_groups',
        'reservations','pages','posts','form_submissions','announcements','media']) {
        db.exec(`ALTER TABLE ${t} ADD COLUMN tenant_id TEXT`);
        db.exec(`UPDATE ${t} SET tenant_id=? WHERE tenant_id IS NULL`, 't0000000-0000-4000-8000-000000000001');
      }
      db.exec('INSERT INTO migrations VALUES (8)');
    }
    if (version < 9) {
      // Map the default tenant to its registrable domain so the Phase 1 Host-based resolver routes
      // admin./shop./www. subdomains to it instead of falling back to the default.
      db.exec("UPDATE tenants SET domain='thien-long.de' WHERE id=? AND (domain IS NULL OR domain='')",
        't0000000-0000-4000-8000-000000000001');
      db.exec('INSERT INTO migrations VALUES (9)');
    }
    if (version < 10) {
      // --- Multi-tenant uniqueness (Phase 2a) ---
      // Make per-shop identifiers unique PER TENANT instead of globally, so a second tenant can reuse
      // the same category name, page/post slug or idempotency key. SQLite cannot alter an inline
      // PRIMARY KEY / UNIQUE, so each affected table is rebuilt (create new → copy → drop → rename).
      // Every referenced id is preserved, and defer_foreign_keys postpones the page_blocks→pages check
      // to commit; pages, which has rows pointing at it, goes through rebuildParent.
      db.exec('PRAGMA defer_foreign_keys=ON');

      // menu_categories: PRIMARY KEY(name) → PRIMARY KEY(tenant_id,name)
      db.exec("CREATE TABLE menu_categories_new(name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80)," +
        "hidden boolean NOT NULL DEFAULT false,schedule_enabled boolean NOT NULL DEFAULT false,days TEXT," +
        "from_time text NOT NULL DEFAULT '00:00',to_time text NOT NULL DEFAULT '23:59',tenant_id TEXT," +
        "PRIMARY KEY(tenant_id,name))");
      db.exec('INSERT INTO menu_categories_new(name,hidden,schedule_enabled,days,from_time,to_time,tenant_id) ' +
        'SELECT name,hidden,schedule_enabled,days,from_time,to_time,tenant_id FROM menu_categories');
      db.exec('DROP TABLE menu_categories');
      db.exec('ALTER TABLE menu_categories_new RENAME TO menu_categories');

      // orders: idempotency_key UNIQUE → UNIQUE(tenant_id,idempotency_key)
      db.exec("CREATE TABLE orders_new(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL,request_hash text NOT NULL," +
        "customer_name text NOT NULL,phone text NOT NULL,address text NOT NULL,note text NOT NULL DEFAULT ''," +
        "items TEXT NOT NULL,total_cents integer NOT NULL CHECK(total_cents>0)," +
        "status text NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','PREPARING','READY','DONE','CANCELLED'))," +
        "created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))," +
        "discount_cents integer NOT NULL DEFAULT 0,promotion_id text,table_number varchar(16),tenant_id TEXT," +
        "UNIQUE(tenant_id,idempotency_key))");
      db.exec('INSERT INTO orders_new(id,idempotency_key,request_hash,customer_name,phone,address,note,items,' +
        'total_cents,status,created_at,discount_cents,promotion_id,table_number,tenant_id) ' +
        'SELECT id,idempotency_key,request_hash,customer_name,phone,address,note,items,total_cents,status,' +
        'created_at,discount_cents,promotion_id,table_number,tenant_id FROM orders');
      db.exec('DROP TABLE orders');
      db.exec('ALTER TABLE orders_new RENAME TO orders');
      db.exec('CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC)');

      // reservations: idempotency_key UNIQUE → UNIQUE(tenant_id,idempotency_key)
      db.exec("CREATE TABLE reservations_new(id CHAR(36) PRIMARY KEY,idempotency_key CHAR(36) NOT NULL," +
        "request_hash CHAR(64) NOT NULL,name VARCHAR(120) NOT NULL,phone VARCHAR(30) NOT NULL,email VARCHAR(160)," +
        "party_size SMALLINT NOT NULL CHECK(party_size BETWEEN 1 AND 30),reserved_at TEXT NOT NULL,note VARCHAR(500)," +
        "status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','seated','cancelled','no_show'))," +
        "source VARCHAR(20) NOT NULL DEFAULT 'web',created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))," +
        "tenant_id TEXT,UNIQUE(tenant_id,idempotency_key))");
      db.exec('INSERT INTO reservations_new(id,idempotency_key,request_hash,name,phone,email,party_size,' +
        'reserved_at,note,status,source,created_at,tenant_id) ' +
        'SELECT id,idempotency_key,request_hash,name,phone,email,party_size,reserved_at,note,status,source,' +
        'created_at,tenant_id FROM reservations');
      db.exec('DROP TABLE reservations');
      db.exec('ALTER TABLE reservations_new RENAME TO reservations');
      db.exec('CREATE INDEX IF NOT EXISTS reservations_at ON reservations(reserved_at)');
      db.exec('CREATE INDEX IF NOT EXISTS reservations_status ON reservations(status)');

      // pages: slug UNIQUE → UNIQUE(tenant_id,slug). page_blocks.page_id→pages(id) stays valid (ids kept).
      rebuildParent(db, 'pages', "CREATE TABLE pages(id CHAR(36) PRIMARY KEY,slug VARCHAR(80) NOT NULL,title TEXT NOT NULL," +
        "seo_title TEXT,seo_description TEXT,status VARCHAR(16) NOT NULL DEFAULT 'draft',published TEXT," +
        "updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT,UNIQUE(tenant_id,slug))",
        'id,slug,title,seo_title,seo_description,status,published,updated_at,tenant_id');

      // posts: slug UNIQUE → UNIQUE(tenant_id,slug); keep FK cover_media_id→media(id).
      db.exec("CREATE TABLE posts_new(id CHAR(36) PRIMARY KEY,slug VARCHAR(120) NOT NULL,title TEXT NOT NULL," +
        "excerpt TEXT NOT NULL,body TEXT NOT NULL,cover_media_id CHAR(36),status VARCHAR(16) NOT NULL DEFAULT 'draft'," +
        "seo_title TEXT NOT NULL,seo_description TEXT NOT NULL,published_at TEXT," +
        "updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT," +
        "UNIQUE(tenant_id,slug),FOREIGN KEY(cover_media_id) REFERENCES media(id))");
      db.exec('INSERT INTO posts_new(id,slug,title,excerpt,body,cover_media_id,status,seo_title,seo_description,' +
        'published_at,updated_at,tenant_id) ' +
        'SELECT id,slug,title,excerpt,body,cover_media_id,status,seo_title,seo_description,published_at,' +
        'updated_at,tenant_id FROM posts');
      db.exec('DROP TABLE posts');
      db.exec('ALTER TABLE posts_new RENAME TO posts');
      db.exec('CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status,published_at)');

      // media_usage: add tenant_id (additive) and backfill from each row's media owner, so link/unlink
      // is scoped per tenant. Without it, two shops sharing a (kind,source_id) — e.g. a page slug or a
      // shared catalog item id — would clobber each other's usage rows.
      db.exec('ALTER TABLE media_usage ADD COLUMN tenant_id TEXT');
      db.exec('UPDATE media_usage SET tenant_id=(SELECT tenant_id FROM media WHERE media.id=media_usage.media_id) WHERE tenant_id IS NULL');

      db.exec('INSERT INTO migrations VALUES (10)');
    }
    if (version < 11) {
      // --- Multi-tenant settings + admin (Phase 2b) ---
      // The three singleton tables (restaurant_settings, reservation_settings, admin_credentials) were
      // keyed by a fixed id=1 and never received tenant_id in Phase 0. Re-key each by tenant_id so every
      // shop has its own settings row and its own admin credential, assigning the existing id=1 row to the
      // default tenant. Nothing references these tables, so each is a plain create → copy → drop → rename.
      db.exec('PRAGMA defer_foreign_keys=ON');
      const DEFAULT_TENANT = 't0000000-0000-4000-8000-000000000001';

      // restaurant_settings: id INTEGER CHECK(id=1) PK → PRIMARY KEY(tenant_id)
      db.exec("CREATE TABLE restaurant_settings_new(tenant_id TEXT PRIMARY KEY,name text NOT NULL," +
        "address text NOT NULL,phone text NOT NULL DEFAULT '',preparation_minutes integer NOT NULL " +
        "CHECK(preparation_minutes BETWEEN 5 AND 180),accepting boolean NOT NULL DEFAULT true,accept_schedule TEXT)");
      db.exec('INSERT INTO restaurant_settings_new(tenant_id,name,address,phone,preparation_minutes,accepting,accept_schedule) ' +
        'SELECT ?,name,address,phone,preparation_minutes,accepting,accept_schedule FROM restaurant_settings', DEFAULT_TENANT);
      db.exec('DROP TABLE restaurant_settings');
      db.exec('ALTER TABLE restaurant_settings_new RENAME TO restaurant_settings');

      // reservation_settings: id INT PK → PRIMARY KEY(tenant_id)
      db.exec("CREATE TABLE reservation_settings_new(tenant_id TEXT PRIMARY KEY," +
        "reservations_enabled BOOLEAN NOT NULL DEFAULT FALSE,slot_minutes SMALLINT NOT NULL DEFAULT 30," +
        "max_party SMALLINT NOT NULL DEFAULT 10,lead_minutes INT NOT NULL DEFAULT 60," +
        "window_days SMALLINT NOT NULL DEFAULT 30,capacity_per_slot SMALLINT NULL,schedule TEXT NOT NULL)");
      db.exec('INSERT INTO reservation_settings_new(tenant_id,reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule) ' +
        'SELECT ?,reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule FROM reservation_settings', DEFAULT_TENANT);
      db.exec('DROP TABLE reservation_settings');
      db.exec('ALTER TABLE reservation_settings_new RENAME TO reservation_settings');

      // admin_credentials: id INTEGER CHECK(id=1) PK → PRIMARY KEY(tenant_id). May hold no row (password
      // never changed from the env bootstrap); then the copy moves nothing and that tenant keeps using the
      // bootstrap password. The salt is carried over unchanged, so existing admin sessions stay valid.
      db.exec('CREATE TABLE admin_credentials_new(tenant_id TEXT PRIMARY KEY,salt TEXT NOT NULL,password_hash TEXT NOT NULL)');
      db.exec('INSERT INTO admin_credentials_new(tenant_id,salt,password_hash) ' +
        'SELECT ?,salt,password_hash FROM admin_credentials', DEFAULT_TENANT);
      db.exec('DROP TABLE admin_credentials');
      db.exec('ALTER TABLE admin_credentials_new RENAME TO admin_credentials');

      db.exec('INSERT INTO migrations VALUES (11)');
    }
    if (version < 12) {
      // --- Harden multi-tenant integrity on every scoped table (Phase 2c) ---
      // tenant_id was added as a NULLABLE column (v8/v10) or sat in a PK without an explicit NOT NULL; make
      // it `tenant_id TEXT NOT NULL` + `FOREIGN KEY(tenant_id) REFERENCES tenants(id)` on all 15 scoped
      // tables, so no row can be orphaned (NULL) or point at a tenant that doesn't exist. SQLite can't
      // ALTER-add NOT NULL or an FK, so each table is rebuilt (create _new -> copy -> drop -> rename) with
      // its existing columns, CHECKs, UNIQUEs and other FKs preserved. defer_foreign_keys=ON defers FK
      // checks to COMMIT so parents (media, pages) can be rebuilt with rebuildParent; no FK uses ON DELETE
      // CASCADE, so dropping a parent can't cascade-delete children. Validated statement-for-statement on a copy of the
      // live DB (counts identical, foreign_key_check empty, integrity_check ok) before shipping. Any stray
      // NULL tenant_id is backfilled to the flagship tenant first so the NOT NULL rebuild can't fail.
      db.exec('PRAGMA defer_foreign_keys=ON');
      const DEFAULT_TENANT = 't0000000-0000-4000-8000-000000000001';
      for (const t of ['announcements', 'form_submissions', 'media', 'media_usage', 'menu_categories',
        'menu_items', 'option_groups', 'orders', 'pages', 'posts', 'promotions', 'reservations']) {
        db.exec(`UPDATE ${t} SET tenant_id=? WHERE tenant_id IS NULL`, DEFAULT_TENANT);
      }

      db.exec("CREATE TABLE menu_items_new(id text PRIMARY KEY,name text NOT NULL,category text NOT NULL,description text NOT NULL DEFAULT '',image text NOT NULL DEFAULT '',price_cents integer NOT NULL CHECK(price_cents>0),sale_cents integer CHECK(sale_cents>0 AND sale_cents<=price_cents),available boolean NOT NULL DEFAULT true,i18n TEXT,spice INTEGER NOT NULL DEFAULT 0,tenant_id TEXT NOT NULL,FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO menu_items_new(id,name,category,description,image,price_cents,sale_cents,available,i18n,spice,tenant_id) SELECT id,name,category,description,image,price_cents,sale_cents,available,i18n,spice,tenant_id FROM menu_items');
      db.exec('DROP TABLE menu_items');
      db.exec('ALTER TABLE menu_items_new RENAME TO menu_items');

      db.exec("CREATE TABLE menu_categories_new(name text NOT NULL CHECK(length(name) BETWEEN 1 AND 80),hidden boolean NOT NULL DEFAULT false,schedule_enabled boolean NOT NULL DEFAULT false,days TEXT,from_time text NOT NULL DEFAULT '00:00',to_time text NOT NULL DEFAULT '23:59',tenant_id TEXT NOT NULL,PRIMARY KEY(tenant_id,name),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO menu_categories_new(name,hidden,schedule_enabled,days,from_time,to_time,tenant_id) SELECT name,hidden,schedule_enabled,days,from_time,to_time,tenant_id FROM menu_categories');
      db.exec('DROP TABLE menu_categories');
      db.exec('ALTER TABLE menu_categories_new RENAME TO menu_categories');

      db.exec('CREATE TABLE option_groups_new(id text PRIMARY KEY,name text NOT NULL,min_select integer NOT NULL DEFAULT 0,max_select integer NOT NULL DEFAULT 1,position integer NOT NULL DEFAULT 0,tenant_id TEXT NOT NULL,FOREIGN KEY(tenant_id) REFERENCES tenants(id))');
      db.exec('INSERT INTO option_groups_new(id,name,min_select,max_select,position,tenant_id) SELECT id,name,min_select,max_select,position,tenant_id FROM option_groups');
      db.exec('DROP TABLE option_groups');
      db.exec('ALTER TABLE option_groups_new RENAME TO option_groups');

      db.exec("CREATE TABLE orders_new(id TEXT PRIMARY KEY,idempotency_key TEXT NOT NULL,request_hash text NOT NULL,customer_name text NOT NULL,phone text NOT NULL,address text NOT NULL,note text NOT NULL DEFAULT '',items TEXT NOT NULL,total_cents integer NOT NULL CHECK(total_cents>0),status text NOT NULL DEFAULT 'NEW' CHECK(status IN ('NEW','PREPARING','READY','DONE','CANCELLED')),created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),discount_cents integer NOT NULL DEFAULT 0,promotion_id text,table_number varchar(16),tenant_id TEXT NOT NULL,UNIQUE(tenant_id,idempotency_key),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO orders_new(id,idempotency_key,request_hash,customer_name,phone,address,note,items,total_cents,status,created_at,discount_cents,promotion_id,table_number,tenant_id) SELECT id,idempotency_key,request_hash,customer_name,phone,address,note,items,total_cents,status,created_at,discount_cents,promotion_id,table_number,tenant_id FROM orders');
      db.exec('DROP TABLE orders');
      db.exec('ALTER TABLE orders_new RENAME TO orders');
      db.exec('CREATE INDEX IF NOT EXISTS orders_created_idx ON orders(created_at DESC)');

      db.exec("CREATE TABLE reservations_new(id CHAR(36) PRIMARY KEY,idempotency_key CHAR(36) NOT NULL,request_hash CHAR(64) NOT NULL,name VARCHAR(120) NOT NULL,phone VARCHAR(30) NOT NULL,email VARCHAR(160),party_size SMALLINT NOT NULL CHECK(party_size BETWEEN 1 AND 30),reserved_at TEXT NOT NULL,note VARCHAR(500),status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','confirmed','seated','cancelled','no_show')),source VARCHAR(20) NOT NULL DEFAULT 'web',created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,UNIQUE(tenant_id,idempotency_key),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO reservations_new(id,idempotency_key,request_hash,name,phone,email,party_size,reserved_at,note,status,source,created_at,tenant_id) SELECT id,idempotency_key,request_hash,name,phone,email,party_size,reserved_at,note,status,source,created_at,tenant_id FROM reservations');
      db.exec('DROP TABLE reservations');
      db.exec('ALTER TABLE reservations_new RENAME TO reservations');
      db.exec('CREATE INDEX IF NOT EXISTS reservations_at ON reservations(reserved_at)');
      db.exec('CREATE INDEX IF NOT EXISTS reservations_status ON reservations(status)');

      rebuildParent(db, 'pages', "CREATE TABLE pages(id CHAR(36) PRIMARY KEY,slug VARCHAR(80) NOT NULL,title TEXT NOT NULL,seo_title TEXT,seo_description TEXT,status VARCHAR(16) NOT NULL DEFAULT 'draft',published TEXT,updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,UNIQUE(tenant_id,slug),FOREIGN KEY(tenant_id) REFERENCES tenants(id))",
        'id,slug,title,seo_title,seo_description,status,published,updated_at,tenant_id');

      db.exec("CREATE TABLE posts_new(id CHAR(36) PRIMARY KEY,slug VARCHAR(120) NOT NULL,title TEXT NOT NULL,excerpt TEXT NOT NULL,body TEXT NOT NULL,cover_media_id CHAR(36),status VARCHAR(16) NOT NULL DEFAULT 'draft',seo_title TEXT NOT NULL,seo_description TEXT NOT NULL,published_at TEXT,updated_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,UNIQUE(tenant_id,slug),FOREIGN KEY(cover_media_id) REFERENCES media(id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO posts_new(id,slug,title,excerpt,body,cover_media_id,status,seo_title,seo_description,published_at,updated_at,tenant_id) SELECT id,slug,title,excerpt,body,cover_media_id,status,seo_title,seo_description,published_at,updated_at,tenant_id FROM posts');
      db.exec('DROP TABLE posts');
      db.exec('ALTER TABLE posts_new RENAME TO posts');
      db.exec('CREATE INDEX IF NOT EXISTS idx_posts_status ON posts(status,published_at)');

      rebuildParent(db, 'media', "CREATE TABLE media(id CHAR(36) PRIMARY KEY,filename VARCHAR(200) NOT NULL,mime VARCHAR(60) NOT NULL,bytes INT NOT NULL,width SMALLINT NOT NULL,height SMALLINT NOT NULL,alt TEXT NOT NULL,storage VARCHAR(8) NOT NULL DEFAULT 'db',data BLOB NOT NULL,created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,FOREIGN KEY(tenant_id) REFERENCES tenants(id))",
        'id,filename,mime,bytes,width,height,alt,storage,data,created_at,tenant_id');
      db.exec('CREATE INDEX IF NOT EXISTS idx_media_created_at ON media(created_at)');

      db.exec('CREATE TABLE media_usage_new(media_id CHAR(36) NOT NULL,kind VARCHAR(32) NOT NULL,source_id VARCHAR(120) NOT NULL,tenant_id TEXT NOT NULL,PRIMARY KEY(media_id,kind,source_id),FOREIGN KEY(media_id) REFERENCES media(id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))');
      db.exec('INSERT INTO media_usage_new(media_id,kind,source_id,tenant_id) SELECT media_id,kind,source_id,tenant_id FROM media_usage');
      db.exec('DROP TABLE media_usage');
      db.exec('ALTER TABLE media_usage_new RENAME TO media_usage');

      db.exec("CREATE TABLE announcements_new(id CHAR(36) PRIMARY KEY,kind VARCHAR(10) NOT NULL CHECK(kind IN ('banner','popup')),content TEXT NOT NULL,media_id CHAR(36),active BOOLEAN NOT NULL DEFAULT TRUE,dismissible BOOLEAN NOT NULL DEFAULT TRUE,starts_at TEXT,ends_at TEXT,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,FOREIGN KEY(media_id) REFERENCES media(id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO announcements_new(id,kind,content,media_id,active,dismissible,starts_at,ends_at,created_at,tenant_id) SELECT id,kind,content,media_id,active,dismissible,starts_at,ends_at,created_at,tenant_id FROM announcements');
      db.exec('DROP TABLE announcements');
      db.exec('ALTER TABLE announcements_new RENAME TO announcements');
      db.exec('CREATE INDEX IF NOT EXISTS idx_announcements_active ON announcements(active,starts_at,ends_at)');

      db.exec("CREATE TABLE form_submissions_new(id CHAR(36) PRIMARY KEY,form VARCHAR(40) NOT NULL DEFAULT 'kontakt',name VARCHAR(120) NOT NULL,email VARCHAR(160),phone VARCHAR(30),message TEXT NOT NULL,meta TEXT,status VARCHAR(16) NOT NULL DEFAULT 'new' CHECK(status IN ('new','read','archived')),created_at TEXT DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO form_submissions_new(id,form,name,email,phone,message,meta,status,created_at,tenant_id) SELECT id,form,name,email,phone,message,meta,status,created_at,tenant_id FROM form_submissions');
      db.exec('DROP TABLE form_submissions');
      db.exec('ALTER TABLE form_submissions_new RENAME TO form_submissions');
      db.exec('CREATE INDEX IF NOT EXISTS idx_form_submissions_status ON form_submissions(status,created_at)');

      db.exec("CREATE TABLE promotions_new(id text PRIMARY KEY,name text NOT NULL,description text NOT NULL DEFAULT '',type text NOT NULL CHECK(type IN ('cart_percent','item_percent','cart_amount','free_delivery','bogo','free_item')),percent integer NOT NULL DEFAULT 0 CHECK(percent BETWEEN 0 AND 100),amount_cents integer NOT NULL DEFAULT 0 CHECK(amount_cents>=0),min_order_cents integer NOT NULL DEFAULT 0 CHECK(min_order_cents>=0),order_mode text NOT NULL DEFAULT 'any' CHECK(order_mode IN ('any','pickup','delivery')),customer text NOT NULL DEFAULT 'any' CHECK(customer IN ('any','new','returning')),once_per_customer boolean NOT NULL DEFAULT false,exclusive boolean NOT NULL DEFAULT false,display text NOT NULL DEFAULT 'always' CHECK(display IN ('always','limited','coupon_only')),days TEXT NOT NULL DEFAULT '[]',from_time text NOT NULL DEFAULT '00:00',to_time text NOT NULL DEFAULT '23:59',coupon text NOT NULL DEFAULT '',active boolean NOT NULL DEFAULT true,used integer NOT NULL DEFAULT 0,created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),tenant_id TEXT NOT NULL,FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO promotions_new(id,name,description,type,percent,amount_cents,min_order_cents,order_mode,customer,once_per_customer,exclusive,display,days,from_time,to_time,coupon,active,used,created_at,tenant_id) SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode,customer,once_per_customer,exclusive,display,days,from_time,to_time,coupon,active,used,created_at,tenant_id FROM promotions');
      db.exec('DROP TABLE promotions');
      db.exec('ALTER TABLE promotions_new RENAME TO promotions');
      db.exec('CREATE INDEX IF NOT EXISTS promotions_active_idx ON promotions(active)');

      db.exec("CREATE TABLE restaurant_settings_new(tenant_id TEXT NOT NULL,name text NOT NULL,address text NOT NULL,phone text NOT NULL DEFAULT '',preparation_minutes integer NOT NULL CHECK(preparation_minutes BETWEEN 5 AND 180),accepting boolean NOT NULL DEFAULT true,accept_schedule TEXT,PRIMARY KEY(tenant_id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))");
      db.exec('INSERT INTO restaurant_settings_new(tenant_id,name,address,phone,preparation_minutes,accepting,accept_schedule) SELECT tenant_id,name,address,phone,preparation_minutes,accepting,accept_schedule FROM restaurant_settings');
      db.exec('DROP TABLE restaurant_settings');
      db.exec('ALTER TABLE restaurant_settings_new RENAME TO restaurant_settings');

      db.exec('CREATE TABLE reservation_settings_new(tenant_id TEXT NOT NULL,reservations_enabled BOOLEAN NOT NULL DEFAULT FALSE,slot_minutes SMALLINT NOT NULL DEFAULT 30,max_party SMALLINT NOT NULL DEFAULT 10,lead_minutes INT NOT NULL DEFAULT 60,window_days SMALLINT NOT NULL DEFAULT 30,capacity_per_slot SMALLINT NULL,schedule TEXT NOT NULL,PRIMARY KEY(tenant_id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))');
      db.exec('INSERT INTO reservation_settings_new(tenant_id,reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule) SELECT tenant_id,reservations_enabled,slot_minutes,max_party,lead_minutes,window_days,capacity_per_slot,schedule FROM reservation_settings');
      db.exec('DROP TABLE reservation_settings');
      db.exec('ALTER TABLE reservation_settings_new RENAME TO reservation_settings');

      db.exec('CREATE TABLE admin_credentials_new(tenant_id TEXT NOT NULL,salt TEXT NOT NULL,password_hash TEXT NOT NULL,PRIMARY KEY(tenant_id),FOREIGN KEY(tenant_id) REFERENCES tenants(id))');
      db.exec('INSERT INTO admin_credentials_new(tenant_id,salt,password_hash) SELECT tenant_id,salt,password_hash FROM admin_credentials');
      db.exec('DROP TABLE admin_credentials');
      db.exec('ALTER TABLE admin_credentials_new RENAME TO admin_credentials');

      db.exec('INSERT INTO migrations VALUES (12)');
    }
    if (version < 13) {
      // Taking orders from a phone: accept with a ready time, refuse with a reason, pickup at a chosen time,
      // pause, holidays, sold out until a date, and a separate access key for the kitchen. Additive only.
      db.exec('ALTER TABLE orders ADD COLUMN number INTEGER');
      db.exec('ALTER TABLE orders ADD COLUMN requested_at TEXT');
      db.exec('ALTER TABLE orders ADD COLUMN accepted_at TEXT');
      db.exec('ALTER TABLE orders ADD COLUMN due_at TEXT');
      db.exec("ALTER TABLE orders ADD COLUMN cancel_reason TEXT NOT NULL DEFAULT ''");
      db.exec('CREATE INDEX IF NOT EXISTS orders_tenant_idx ON orders(tenant_id,created_at DESC)');
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN paused_until TEXT');
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN pause_message TEXT NOT NULL DEFAULT ''");
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN holidays TEXT NOT NULL DEFAULT '[]'");
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN order_ahead INTEGER NOT NULL DEFAULT 0 CHECK(order_ahead BETWEEN 0 AND 14)');
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN auto_accept BOOLEAN NOT NULL DEFAULT FALSE');
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN kitchen_key TEXT');
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN logo TEXT NOT NULL DEFAULT ''");
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN accent TEXT NOT NULL DEFAULT ''");
      db.exec('ALTER TABLE menu_items ADD COLUMN hidden BOOLEAN NOT NULL DEFAULT FALSE');
      db.exec('ALTER TABLE menu_items ADD COLUMN back_at TEXT');
      db.exec('ALTER TABLE options ADD COLUMN available BOOLEAN NOT NULL DEFAULT TRUE');
      db.exec('ALTER TABLE options ADD COLUMN back_at TEXT');
      // Dishes switched off so far were off the menu altogether; "sold out" is new and stays visible.
      db.exec('UPDATE menu_items SET hidden=1,available=1 WHERE available=0');
      // The closing days the first shop already announces on its site.
      db.exec("UPDATE restaurant_settings SET holidays=? WHERE tenant_id='t0000000-0000-4000-8000-000000000001'",
        '[{"from":"2026-12-24","to":"2026-12-25","note":""},{"from":"2026-12-31","to":"2027-01-01","note":""}]');
      db.exec('INSERT INTO migrations VALUES (13)');
    }
    if (version < 14) {
      // The owner arranges the menu: the places start out as guests have seen it so far.
      db.exec('ALTER TABLE menu_categories ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE menu_items ADD COLUMN position INTEGER NOT NULL DEFAULT 0');
      db.exec(`UPDATE menu_items SET position=o.place FROM (
        SELECT id,ROW_NUMBER() OVER (PARTITION BY tenant_id,category ORDER BY id) AS place FROM menu_items
      ) o WHERE o.id=menu_items.id`);
      const familiar = [
        'Vorspeisen', 'Große Vorspeisen (für 2 Personen)', 'Thailändische Suppen', 'Hühnerfleisch Gerichte',
        'Rindfleisch Gerichte', 'Knusprige Ente', 'Meeresfrüchte', 'Mangosoße-Gerichte',
        'Vegetarische Gerichte', 'Vietnamesische Gerichte', 'Thailändische Gerichte', 'Nudel / Reis Gerichte',
        'Menüs ab 2 Personen (inkl. Reis)', 'Sashimi', 'Nigiri (je 2 Stk.)', 'Maki (aufgeschnitten in 6 Stk.)',
        'Inside-Out-Maki (aufgeschnitten in 8 Stk.)', 'Gegrillte I.O-Maki (8 Stk.)', 'Futo Roll', 'Temaki',
        'Sommerrolle Roll (Maki gerollt mit Reispapier, 8 Stk.)', 'Thien Long Rolls (8 Stk.)', 'Tempura Big Roll / Panierte Roll', 'Tempura Maki (6 Stk., panierte Rolls mit Spezial-Unagi-Soße)',
        'Supreme Roll', 'Sushi Bowl', 'Sushi Menü (Platten)', 'Special-Menü (des Sushi-Kochs)',
        'Sandwiches (jew. 4 Stk.)', 'Alkoholfreie Getränke', 'Erfrischende Limonade', 'Säfte',
        'Tee', 'Kaffee', 'Biere', 'Weine & Spirituosen',
        'Homemade Alcoholic (Cocktails)', 'Desserts',
      ];
      db.exec(`UPDATE menu_categories SET position=o.place FROM (
        SELECT c.tenant_id,c.name,ROW_NUMBER() OVER (PARTITION BY c.tenant_id ORDER BY p.key IS NULL,p.key,d.first IS NULL,d.first,c.name) AS place
        FROM menu_categories c
        LEFT JOIN json_each(?) p ON p.value=c.name
        LEFT JOIN (SELECT tenant_id,category,MIN(id) AS first FROM menu_items GROUP BY tenant_id,category) d ON d.tenant_id=c.tenant_id AND d.category=c.name
      ) o WHERE o.tenant_id=menu_categories.tenant_id AND o.name=menu_categories.name`, JSON.stringify(familiar));
      // Ordering from the table stays on where it was possible until now; a new shop switches it on itself.
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN table_orders BOOLEAN NOT NULL DEFAULT FALSE');
      db.exec('UPDATE restaurant_settings SET table_orders=1');
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN language TEXT NOT NULL DEFAULT 'de' CHECK(language IN ('de','vi','en'))");
      // Phones that are told about new orders, and the platform's key for the push services.
      db.exec('CREATE TABLE push_devices(endpoint TEXT PRIMARY KEY,tenant_id TEXT NOT NULL REFERENCES tenants(id),p256dh TEXT NOT NULL,auth TEXT NOT NULL,seen_at TEXT NOT NULL)');
      db.exec('CREATE INDEX push_devices_tenant_idx ON push_devices(tenant_id)');
      db.exec('CREATE TABLE app_keys(name TEXT PRIMARY KEY,value TEXT NOT NULL)');
      db.exec('INSERT INTO migrations VALUES (14)');
    }
    if (version < 15) {
      // What a shop states about its dishes: allergens and additives (NULL: nothing said yet), and marks such as "vegan".
      db.exec('ALTER TABLE menu_items ADD COLUMN allergens TEXT');
      db.exec("ALTER TABLE menu_items ADD COLUMN marks TEXT NOT NULL DEFAULT '[]'");
      db.exec('INSERT INTO migrations VALUES (15)');
    }
    if (version < 16) {
      // An order nobody answers: the guest is told after this many minutes (0: never), and before that the operator.
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN answer_minutes INTEGER NOT NULL DEFAULT 15 CHECK(answer_minutes BETWEEN 0 AND 120)');
      db.exec('ALTER TABLE orders ADD COLUMN escalated_at TEXT');
      db.exec("CREATE INDEX orders_waiting_idx ON orders(created_at) WHERE status='NEW'");
      // The operator's own phones stand in the same list, without a shop.
      db.exec('ALTER TABLE push_devices RENAME TO push_devices_old');
      db.exec('CREATE TABLE push_devices(endpoint TEXT PRIMARY KEY,tenant_id TEXT REFERENCES tenants(id),p256dh TEXT NOT NULL,auth TEXT NOT NULL,seen_at TEXT NOT NULL)');
      db.exec('INSERT INTO push_devices SELECT endpoint,tenant_id,p256dh,auth,seen_at FROM push_devices_old');
      db.exec('DROP TABLE push_devices_old');
      db.exec('CREATE INDEX push_devices_tenant_idx ON push_devices(tenant_id)');
      db.exec('INSERT INTO migrations VALUES (16)');
    }
    if (version < 17) {
      // Promotions for single dishes, with a first and a last day and a limit on how often they can be used.
      for (const column of ["dishes TEXT NOT NULL DEFAULT '[]'", "categories TEXT NOT NULL DEFAULT '[]'", 'starts_on TEXT', 'ends_on TEXT',
        'max_uses INTEGER CHECK(max_uses>0)']) db.exec('ALTER TABLE promotions ADD COLUMN ' + column);
      // A code now says for itself that the promotion needs it, so one with a code can have hours as well.
      db.exec("UPDATE promotions SET coupon='' WHERE display<>'coupon_only'");
      db.exec("UPDATE promotions SET display='always' WHERE display='coupon_only'");
      // An order takes one promotion, the better one, so this never had an effect.
      db.exec('ALTER TABLE promotions DROP COLUMN exclusive');
      // Refused orders were counted, too.
      db.exec("UPDATE promotions SET used=(SELECT COUNT(*) FROM orders WHERE promotion_id=promotions.id AND status<>'CANCELLED')");
      db.exec('INSERT INTO migrations VALUES (17)');
    }
    if (version < 18) {
      // How many guests open the ordering page and how far they come. Sums per day, nothing about who.
      db.exec("CREATE TABLE visits(tenant_id TEXT NOT NULL REFERENCES tenants(id),day TEXT NOT NULL,step TEXT NOT NULL CHECK(step IN ('menu','basket','checkout','order')),hits INTEGER NOT NULL,PRIMARY KEY(tenant_id,day,step)) WITHOUT ROWID");
      db.exec('INSERT INTO migrations VALUES (18)');
    }
    if (version < 19) {
      // Guests who book a table may choose their dishes at once, where the shop offers it.
      db.exec('ALTER TABLE reservation_settings ADD COLUMN preorder INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE orders ADD COLUMN reservation_id TEXT REFERENCES reservations(id)');
      db.exec('CREATE INDEX orders_reservation_idx ON orders(reservation_id) WHERE reservation_id IS NOT NULL');
      db.exec('INSERT INTO migrations VALUES (19)');
    }
    if (version < 20) {
      // Sessions that were signed out before they ran out, as hashes.
      db.exec('CREATE TABLE signed_out(token TEXT PRIMARY KEY,expires_at TEXT NOT NULL) WITHOUT ROWID');
      db.exec('INSERT INTO migrations VALUES (20)');
    }
    if (version < 21) {
      // The shop's own drivers: off until it names postcodes and switches it on.
      db.exec('ALTER TABLE restaurant_settings ADD COLUMN delivery INTEGER NOT NULL DEFAULT 0');
      db.exec("ALTER TABLE restaurant_settings ADD COLUMN delivery_areas TEXT NOT NULL DEFAULT '[]'");
      // An order with a fee, be it 0, is delivered. Its driver needs so many minutes, and left at that time.
      db.exec('ALTER TABLE orders ADD COLUMN delivery_fee_cents INTEGER CHECK(delivery_fee_cents>=0)');
      db.exec('ALTER TABLE orders ADD COLUMN delivery_minutes INTEGER NOT NULL DEFAULT 0');
      db.exec('ALTER TABLE orders ADD COLUMN left_at TEXT');
      db.exec('INSERT INTO migrations VALUES (21)');
    }
  });
}

export function withStorage<T>(storage: DurableObjectStorage, work: () => Promise<T>) {
  return active.run(storage, work);
}
function current() {
  const storage = active.getStore();
  if (!storage) throw Error('Missing restaurant storage');
  return storage;
}
export function transaction<T>(work: () => Promise<T>) {
  return current().transaction(async () => work());
}

const json = new Set(['days','items','i18n','schedule','acceptSchedule','content','alt','published',
  'title','seo_title','seo_description','body','excerpt','data','meta','holidays','allergens','marks',
  'dishes','categories','deliveryAreas']);
const flags = new Set(['hidden','scheduleEnabled','oncePerCustomer','active','dismissible',
  'reservations_enabled','preorder','visible','available','accepting','auto_accept','delivery']);
function decode(row: Record<string, unknown>) {
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof ArrayBuffer) row[key] = Buffer.from(value);
    else if (typeof value === 'string' && json.has(key)) row[key] = JSON.parse(value);
    else if (typeof value === 'string' && key.endsWith('_at')) row[key] = new Date(value);
    else if (flags.has(key) && value !== null) row[key] = Boolean(value);
  }
  return row;
}
export async function sql(parts: TemplateStringsArray, ...values: unknown[]) {
  // The Durable Object serializes requests, including the entire read/modify/write cycle.
  const query = parts.join('?').replace(/ FOR UPDATE$/i, '').replace(/CURRENT_TIMESTAMP/g, "strftime('%Y-%m-%dT%H:%M:%fZ','now')");
  const args = values.map(x => x instanceof Date ? x.toISOString() : typeof x === 'boolean' ? Number(x) : x);
  try {
    const cursor = current().sql.exec(query, ...args);
    if (/^SELECT/i.test(query.trim())) return cursor.toArray().map(decode);
    return { affectedRows: cursor.rowsWritten };
  } catch (error) {
    if (String(error).includes('UNIQUE constraint failed')) throw Object.assign(Error('Duplicate'), { code: '23505' });
    throw error;
  }
}
export async function insertOnce(parts: TemplateStringsArray, ...values: unknown[]) {
  try { return await sql(parts, ...values); }
  catch (error) {
    if ((error as {code?:string}).code === '23505') return {affectedRows:0};
    throw error;
  }
}
export async function recordHit(key: string, windowSeconds = 300) {
  const db = current().sql;
  const now = Math.floor(Date.now()/1000);
  db.exec('DELETE FROM rate_limits WHERE expires_at <= ?', now);
  const row = db.exec('INSERT INTO rate_limits(key,hits,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET hits=hits+1 RETURNING hits,expires_at', key, now+windowSeconds).one();
  return {hits:Number(row.hits),retryAfter:Math.max(1,Number(row.expires_at)-now)};
}
