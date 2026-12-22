#!/usr/bin/env node
// Import the transcribed Thien Long menu (db/seed/menu-i18n.json) into the MySQL schema.
//
// Maps the structured menu onto the live tables:
//   menu_categories(name)                          <- category.name.de  (German name = PK key)
//   menu_items(id,name,category,description,image,price_cents,sale_cents,available,i18n)
//   option_groups(id,name,min_select,max_select)   <- size / variant groups
//   options(id,group_id,name,price_cents)          <- each size / variant, priced as a SURCHARGE
//   item_option_groups(item_id,group_id,position)  <- link
//
// Price model: option.price_cents is a surcharge added to the item base price (see server/options.ts).
//   - item has `price` only                -> base = price,            no options
//   - item has `prices` {size: eur}         -> base = min(size),        group "Größe"   min1/max1, option surcharge = size - base
//   - item has `variants` [..] (no base)    -> base = min(variant),     group "Variante" min1/max1, option surcharge = variant - base
//   - item has `price` + `variants`         -> base = price,            group "Variante" min0/max1, option surcharge = variant - base
//   - `price_per_person` is informational   -> ignored (base uses `price`; no DB column for per-person)
//
// i18n: only menu_items carry i18n in the schema ({name:{de,en,vi},description:{de,en,vi}}).
//       Category names and option labels are stored in German only (no i18n column). The full
//       VI/EN strings live in db/seed/menu-i18n.json if the schema is later extended.
//
// Usage:
//   node scripts/import-menu.mjs                 # print SQL to stdout (offline, no DB needed)
//   node scripts/import-menu.mjs --out menu.sql  # write SQL to a file
//   node scripts/import-menu.mjs --execute       # run against $DATABASE_URL in one transaction (idempotent)
//
import {readFileSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const EXECUTE = args.includes('--execute');
const OUT = (()=>{const i=args.indexOf('--out');return i>=0?args[i+1]:null;})();
const SRC = (()=>{const i=args.indexOf('--src');return i>=0?args[i+1]:join(__dirname,'..','db','seed','menu-i18n.json');})();

const menu = JSON.parse(readFileSync(SRC,'utf8'));
const cents = eur => Math.round(Number(eur)*100);

// ---- build an in-memory plan (statements as {text, params}) --------------------------------
const categories = new Map();        // germanName -> true
const items = [];                    // {id,name,category,description,image,price_cents,sale_cents,available,i18n}
const groups = [];                   // {id,name,min,max}
const options = [];                  // {id,group_id,name,price_cents,position}
const links = [];                    // {item_id,group_id,position}
const warnings = [];

for (const cat of menu.categories) {
  const catName = cat.name.de;
  categories.set(catName, true);
  let pos = 0;
  for (const it of cat.items) {
    const id = `${cat.id}-${String(++pos).padStart(3,'0')}`;
    const i18n = {name: it.name};
    if (it.desc) i18n.description = it.desc;

    // ---- resolve base price + option group -------------------------------------------------
    let base = null;
    let group = null;   // {name, min, max, opts:[{name, surcharge}]}

    if (Array.isArray(it.variants) && it.variants.length) {
      const prices = it.variants.map(v=>Number(v.price));
      base = (typeof it.price === 'number') ? cents(it.price) : cents(Math.min(...prices));
      const min = (typeof it.price === 'number') ? 0 : 1;   // plain allowed only when a base dish exists
      group = {name:'Variante', min, max:1, opts: it.variants.map(v=>({
        name: v.label.de,
        surcharge: Math.max(0, cents(v.price) - base),
      }))};
    } else if (it.prices && typeof it.prices === 'object') {
      const entries = Object.entries(it.prices).map(([size,eur])=>[size,cents(eur)]);
      base = Math.min(...entries.map(([,c])=>c));
      group = {name:'Größe', min:1, max:1, opts: entries.map(([size,c])=>({
        name: size, surcharge: Math.max(0, c - base),
      }))};
    } else if (typeof it.price === 'number') {
      base = cents(it.price);
    }

    if (base === null || base <= 0) { warnings.push(`skip ${id} "${it.name.de}" — no usable price`); continue; }

    items.push({
      id, name: it.name.de, category: catName,
      description: it.desc ? it.desc.de : '',
      image: '', price_cents: base, sale_cents: null, available: 1,
      i18n: JSON.stringify(i18n),
    });

    if (group) {
      const gid = `${id}-g`;
      groups.push({id:gid, name:group.name, min:group.min, max:group.max});
      let op = 0;
      for (const o of group.opts) options.push({id:`${gid}-${++op}`, group_id:gid, name:o.name, price_cents:o.surcharge, position:op});
      links.push({item_id:id, group_id:gid, position:0});
    }
  }
}

// ---- SQL generation (offline) --------------------------------------------------------------
const esc = s => `'${String(s).replace(/\\/g,'\\\\').replace(/'/g,"''")}'`;
function toSql() {
  const L = [];
  L.push('-- Thien Long menu import (generated by scripts/import-menu.mjs)');
  L.push('START TRANSACTION;');
  L.push('-- categories');
  for (const name of categories.keys()) L.push(`INSERT IGNORE INTO menu_categories(name) VALUES(${esc(name)});`);
  L.push('-- items (re-runnable: ON DUPLICATE KEY UPDATE)');
  for (const it of items) L.push(
    `INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,available,i18n) VALUES(`+
    `${esc(it.id)},${esc(it.name)},${esc(it.category)},${esc(it.description)},${esc(it.image)},${it.price_cents},`+
    `${it.sale_cents===null?'NULL':it.sale_cents},${it.available},${esc(it.i18n)}) `+
    `ON DUPLICATE KEY UPDATE name=VALUES(name),category=VALUES(category),description=VALUES(description),`+
    `price_cents=VALUES(price_cents),sale_cents=VALUES(sale_cents),i18n=VALUES(i18n);`);
  L.push('-- option groups + options (clear each group first so re-runs stay clean)');
  for (const g of groups) {
    L.push(`DELETE o FROM options o WHERE o.group_id=${esc(g.id)};`);
    L.push(`INSERT INTO option_groups(id,name,min_select,max_select) VALUES(${esc(g.id)},${esc(g.name)},${g.min},${g.max}) `+
      `ON DUPLICATE KEY UPDATE name=VALUES(name),min_select=VALUES(min_select),max_select=VALUES(max_select);`);
  }
  for (const o of options) L.push(
    `INSERT INTO options(id,group_id,name,price_cents,position) VALUES(${esc(o.id)},${esc(o.group_id)},${esc(o.name)},${o.price_cents},${o.position});`);
  L.push('-- links');
  for (const lk of links) {
    L.push(`DELETE FROM item_option_groups WHERE item_id=${esc(lk.item_id)} AND group_id=${esc(lk.group_id)};`);
    L.push(`INSERT INTO item_option_groups(item_id,group_id,position) VALUES(${esc(lk.item_id)},${esc(lk.group_id)},${lk.position});`);
  }
  L.push('COMMIT;');
  return L.join('\n')+'\n';
}

// ---- live execute --------------------------------------------------------------------------
async function execute() {
  const url = process.env.DATABASE_URL;
  if (!url) { console.error('DATABASE_URL required for --execute'); process.exit(1); }
  const mysql = (await import('mysql2/promise')).default;
  const conn = await mysql.createConnection({uri:url, multipleStatements:false});
  try {
    await conn.beginTransaction();
    for (const name of categories.keys())
      await conn.execute('INSERT IGNORE INTO menu_categories(name) VALUES(?)',[name]);
    for (const it of items)
      await conn.execute(
        'INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,available,i18n) VALUES(?,?,?,?,?,?,?,?,?) '+
        'ON DUPLICATE KEY UPDATE name=VALUES(name),category=VALUES(category),description=VALUES(description),price_cents=VALUES(price_cents),sale_cents=VALUES(sale_cents),i18n=VALUES(i18n)',
        [it.id,it.name,it.category,it.description,it.image,it.price_cents,it.sale_cents,it.available,it.i18n]);
    for (const g of groups) {
      await conn.execute('DELETE FROM options WHERE group_id=?',[g.id]);
      await conn.execute('INSERT INTO option_groups(id,name,min_select,max_select) VALUES(?,?,?,?) ON DUPLICATE KEY UPDATE name=VALUES(name),min_select=VALUES(min_select),max_select=VALUES(max_select)',[g.id,g.name,g.min,g.max]);
    }
    for (const o of options)
      await conn.execute('INSERT INTO options(id,group_id,name,price_cents,position) VALUES(?,?,?,?,?)',[o.id,o.group_id,o.name,o.price_cents,o.position]);
    for (const lk of links) {
      await conn.execute('DELETE FROM item_option_groups WHERE item_id=? AND group_id=?',[lk.item_id,lk.group_id]);
      await conn.execute('INSERT INTO item_option_groups(item_id,group_id,position) VALUES(?,?,?)',[lk.item_id,lk.group_id,lk.position]);
    }
    await conn.commit();
    console.error('Imported OK (committed).');
  } catch (e) { await conn.rollback(); console.error('Rolled back:', e.message); process.exit(1); }
  finally { await conn.end(); }
}

// ---- run -----------------------------------------------------------------------------------
console.error(`Plan: ${categories.size} categories, ${items.length} items, ${groups.length} option groups, ${options.length} options, ${links.length} links.`);
for (const w of warnings) console.error('  ! '+w);

if (EXECUTE) { await execute(); }
else { const sql = toSql(); if (OUT) { writeFileSync(OUT, sql); console.error(`SQL written to ${OUT}`); } else { process.stdout.write(sql); } }
