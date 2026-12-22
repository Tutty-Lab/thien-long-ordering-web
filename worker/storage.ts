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
  'title','seo_title','seo_description','body','excerpt','data','meta']);
const flags = new Set(['hidden','scheduleEnabled','oncePerCustomer','active','dismissible',
  'reservations_enabled','visible','available','accepting','exclusive']);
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
export async function recordHit(key: string) {
  const db = current().sql;
  const now = Math.floor(Date.now()/1000);
  db.exec('DELETE FROM rate_limits WHERE expires_at <= ?', now);
  const row = db.exec('INSERT INTO rate_limits(key,hits,expires_at) VALUES(?,1,?) ON CONFLICT(key) DO UPDATE SET hits=hits+1 RETURNING hits,expires_at', key, now+300).one();
  return {hits:Number(row.hits),retryAfter:Math.max(1,Number(row.expires_at)-now)};
}
