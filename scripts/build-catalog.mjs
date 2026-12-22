#!/usr/bin/env node
// Build the Cloudflare Worker seed from the real Thien Long menu (db/seed/menu-i18n.json).
//
// The Worker (Durable Object + SQLite) seeds its menu from these files via worker/storage.ts:
//   db/seed/catalog.json  -> flat array of menu_items, incl. embedded i18n
//   db/seed/options.json  -> { groups, options, links } for size/variant option groups
//
// IDs, pricing and the surcharge model are IDENTICAL to scripts/import-menu.mjs (the MySQL
// importer), so both backends serve the same ids and prices.
//   - item has `price` only            -> base = price, no options
//   - item has `prices` {size: eur}     -> base = min, group "Größe"   min1/max1, surcharge = size - base
//   - item has `variants` [..] (no base)-> base = min, group "Variante" min1/max1, surcharge = variant - base
//   - item has `price` + `variants`     -> base = price, group "Variante" min0/max1, surcharge = variant - base
//   - `price_per_person` is ignored
//
// i18n shape on each item: {name:{de,en,vi}, description?:{de,en,vi}} (stored as JSON text in SQLite).
//
// Usage: node scripts/build-catalog.mjs          # writes db/seed/catalog.json + db/seed/options.json
//        node scripts/build-catalog.mjs --check   # print the plan only, write nothing

import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const CHECK = process.argv.includes('--check');
const SRC = join(__dirname, '..', 'db', 'seed', 'menu-i18n.json');
const CATALOG_OUT = join(__dirname, '..', 'db', 'seed', 'catalog.json');
const OPTIONS_OUT = join(__dirname, '..', 'db', 'seed', 'options.json');
const PLACEHOLDER = '/restaurant/logo_thien_long-removebg-preview-1.png';

// Representative photo per category, served from the frontend's public/restaurant folder.
// Drinks and desserts keep the logo placeholder (no honest per-category photo available).
const l = n => `/restaurant/landing/${n}.webp`;
const CATEGORY_IMAGE = {
  vorspeisen: l('karte-dampf'),
  grosse_vorspeisen: l('karte-dampf'),
  thai_suppen: l('karte-suppen'),
  vietnam_gerichte: l('lust-nudeln'),
  nudel_reis: l('lust-reis'),
  huhnerfleisch_gerichte: l('karte-wok'),
  rindfleisch_gerichte: l('karte-wok'),
  meeresfruchte: l('galerie-lachs'),
  knusprige_ente: l('lust-ente'),
  vegetarische_gerichte: l('karte-wok'),
  thai_gerichte: l('karte-curry'),
  mangososse_gerichte: l('karte-curry'),
  menus_ab_2: l('mittagsmenue-1'),
  sushi_nigiri: '/restaurant/Nigiri-Sushi.jpg',
  sushi_maki: l('galerie-maki'),
  sushi_temaki: l('karte-sushi'),
  sushi_sandwiches: l('karte-sushi'),
  sushi_inside_out: l('galerie-inside-out'),
  sushi_gegrillte_io: l('galerie-inside-out'),
  sushi_tempura_big_roll: l('galerie-tempura'),
  sushi_futo_roll: l('galerie-maki'),
  sushi_tempura_maki: l('galerie-tempura'),
  sashimi: l('lust-sashimi'),
  thien_long_rolls: l('karte-sushi'),
  supreme_roll: l('karte-sushi'),
  sommerrolle_roll: l('karte-sushi'),
  special_menu: l('mittagsmenue-sushi'),
  sushi_menu_platten: l('galerie-platten'),
  sushi_bowl: l('karte-sushi'),
};
const imageFor = catId => CATEGORY_IMAGE[catId] ?? PLACEHOLDER;

const menu = JSON.parse(readFileSync(SRC, 'utf8'));
const cents = eur => Math.round(Number(eur) * 100);

const items = [];
const groups = [];
const options = [];
const links = [];
const warnings = [];
const categorySet = new Set();

for (const cat of menu.categories) {
  const catName = cat.name.de;
  categorySet.add(catName);
  let pos = 0;
  for (const it of cat.items) {
    const id = `${cat.id}-${String(++pos).padStart(3, '0')}`;
    const i18n = {name: it.name};
    if (it.desc) i18n.description = it.desc;

    let base = null;
    let group = null; // {name, min, max, opts:[{name, surcharge}]}

    if (Array.isArray(it.variants) && it.variants.length) {
      const prices = it.variants.map(v => Number(v.price));
      base = (typeof it.price === 'number') ? cents(it.price) : cents(Math.min(...prices));
      const min = (typeof it.price === 'number') ? 0 : 1;
      group = {name: 'Variante', min, max: 1, opts: it.variants.map(v => ({
        name: v.label.de,
        surcharge: Math.max(0, cents(v.price) - base),
      }))};
    } else if (it.prices && typeof it.prices === 'object') {
      const entries = Object.entries(it.prices).map(([size, eur]) => [size, cents(eur)]);
      base = Math.min(...entries.map(([, c]) => c));
      group = {name: 'Größe', min: 1, max: 1, opts: entries.map(([size, c]) => ({
        name: size, surcharge: Math.max(0, c - base),
      }))};
    } else if (typeof it.price === 'number') {
      base = cents(it.price);
    }

    if (base === null || base <= 0) { warnings.push(`skip ${id} "${it.name.de}" — no usable price`); continue; }

    items.push({
      id,
      name: it.name.de,
      category: catName,
      description: it.desc ? it.desc.de : '',
      image: imageFor(cat.id),
      price_cents: base,
      sale_cents: null,
      i18n,
    });

    if (group) {
      const gid = `${id}-g`;
      groups.push({id: gid, name: group.name, min_select: group.min, max_select: group.max, position: 0});
      let op = 0;
      for (const o of group.opts) options.push({id: `${gid}-${++op}`, group_id: gid, name: o.name, price_cents: o.surcharge, position: op});
      links.push({item_id: id, group_id: gid, position: 0});
    }
  }
}

console.error(`Plan: ${categorySet.size} categories, ${items.length} items, ${groups.length} option groups, ${options.length} options, ${links.length} links.`);
for (const w of warnings) console.error('  ! ' + w);

if (!CHECK) {
  writeFileSync(CATALOG_OUT, JSON.stringify(items, null, 0) + '\n');
  writeFileSync(OPTIONS_OUT, JSON.stringify({groups, options, links}, null, 0) + '\n');
  console.error(`Wrote ${CATALOG_OUT}`);
  console.error(`Wrote ${OPTIONS_OUT}`);
}
