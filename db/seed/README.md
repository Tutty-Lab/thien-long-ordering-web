# Menu seed — Thien Long

Transcribed full menu (Speisekarte, Stand 28.02.2026), 3 languages.

## Files
- `menu-i18n.json` — source data: 38 categories, 348 items, each `name`/`desc`/variant-label as `{de,vi,en}`.
- `menu-import.sql` — generated SQL (re-runnable) for the MySQL schema. **Regenerate, don't hand-edit.**

Two backends consume this same source, with identical ids and prices:
- **MySQL (Hostinger phase):** `scripts/import-menu.mjs` → `menu-import.sql`.
- **Cloudflare Worker (current temp host):** `scripts/build-catalog.mjs` → `db/005_catalog.json` (flat items + embedded i18n) and `db/006_options.json` (`{groups,options,links}`). `worker/storage.ts` seeds these on install (migration v1) and refreshes an older partial seed (migration v4). Regenerate with `node scripts/build-catalog.mjs`, rebuild the Worker, then deploy.

## Import
Run migrations first (`scripts/migrate.ts`), then:

```bash
# A) Offline: regenerate the SQL, then run it yourself
node scripts/import-menu.mjs --out db/seed/menu-import.sql
mysql <db> < db/seed/menu-import.sql

# B) Direct: import into $DATABASE_URL in one transaction (idempotent)
DATABASE_URL='mysql://user:pass@host:3306/db' node scripts/import-menu.mjs --execute
```

Re-running updates rows in place (ON DUPLICATE KEY UPDATE; option groups are cleared and rebuilt), so it is safe to run after editing `menu-i18n.json`.

## Mapping
- `menu_categories.name` = German category name (PK).
- `menu_items`: id = `<category-id>-NNN`; `price_cents` = base in cents; `i18n` = `{name,description}` each `{de,en,vi}`; `image=''` (no per-dish photos yet).
- Variants / sizes → an `option_groups` + `options` set, priced as a **surcharge** over the item base (matches `server/options.ts`):
  - `price` only → no options.
  - `prices {size}` → group "Größe", min1/max1, surcharge = size − cheapest.
  - `variants` only → group "Variante", min1/max1 (must choose), surcharge = variant − cheapest.
  - `price` + `variants` → group "Variante", min0/max1 (plain allowed), surcharge = variant − base.

## Known limitation
Both schemas store i18n only on `menu_items` (name + description). **Category names and option labels are German-only** — the VI/EN for those live in `menu-i18n.json` and need a schema extension (i18n column on `menu_categories` / `options`) to reach the DB.

On Cloudflare the Worker seeds menu photos as the logo placeholder (`image`); real per-dish images are uploaded later via the admin media library.
