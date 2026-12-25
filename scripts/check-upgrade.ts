// The first shop's database dates from before there were several shops (storage version 7). This builds such a
// database with everything one row can point to, starts the built Worker on it and checks that the upgrade goes
// through and every row is still there. Run through `npm run test:worker`.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { startWorker } from './worker-harness.js';

const folder = mkdtempSync(join(tmpdir(), 'thien-long-upgrade-'));
const bindings = { SESSION_SECRET: randomUUID() + randomUUID(), ADMIN_PASSWORD: randomUUID() };

// Runs SQL on the shop's database in place of the API.
type Row = Record<string, unknown>;
const direct = `
  export class Restaurant {
    constructor(state) { this.sql = state.storage.sql; }
    async fetch(request) {
      const rows = this.sql.exec(await request.text()).toArray();
      return new Response(JSON.stringify(rows, (_, x) => x instanceof ArrayBuffer ? [...new Uint8Array(x)] : x));
    }
  }
  export default { fetch: (request, env) => env.RESTAURANT.get(env.RESTAURANT.idFromName('thien-long')).fetch(request) };`;
async function database<T>(work: (sql: (text: string) => Promise<Row[]>) => Promise<T>) {
  const { root, dispose } = await startWorker({}, undefined, { folder, script: direct });
  try {
    return await work(async (body) => {
      const res = await fetch(root, { method: 'POST', body });
      assert.equal(res.status, 200, `${body.slice(0, 200)}: ${res.status}`);
      return (await res.json()) as Row[];
    });
  } finally {
    await dispose();
  }
}
type Sql = Parameters<Parameters<typeof database>[0]>[0];
async function everything(sql: Sql) {
  const tables = await sql("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '\\_cf%' ESCAPE '\\'");
  const rows: Record<string, Row[]> = {};
  for (const { name } of tables) rows[String(name)] = await sql(`SELECT * FROM ${name}`);
  return rows;
}

const old = `
  CREATE TABLE migrations(version INTEGER PRIMARY KEY);
  INSERT INTO migrations VALUES (1),(2),(3),(4),(5),(6),(7);
  CREATE TABLE admin_credentials(id INTEGER PRIMARY KEY CHECK(id=1),salt TEXT NOT NULL,password_hash TEXT NOT NULL);
  INSERT INTO admin_credentials VALUES (1,'salt','hash');
  UPDATE restaurant_settings SET phone='07321 1',accepting=0,accept_schedule='[]';
  INSERT INTO menu_categories(name,hidden) VALUES ('Suppen',0),('Tee',1);
  INSERT INTO menu_items(id,name,category,image,price_cents,available) VALUES
    ('suppen-001','Pho','Suppen','/api/index?action=media&id=photo',990,1),('tee-001','Tee','Tee','',350,0);
  INSERT INTO option_groups(id,name,min_select) VALUES ('size','Größe',1);
  INSERT INTO options(id,group_id,name,price_cents) VALUES ('size-l','size','Groß',200);
  INSERT INTO item_option_groups(item_id,group_id) VALUES ('suppen-001','size');
  INSERT INTO promotions(id,name,type,percent,coupon) VALUES ('deal','Zehn','cart_percent',10,'ZEHN');
  INSERT INTO orders(id,idempotency_key,request_hash,customer_name,phone,address,items,total_cents,promotion_id) VALUES
    ('order-1','key-1','hash','Gast','0123456789','Abholung','[]',990,'deal'),
    ('order-2','key-2','hash','Gast','0123456789','Tisch 4','[]',350,NULL);
  INSERT INTO reservations(id,idempotency_key,request_hash,name,phone,party_size,reserved_at) VALUES
    ('table-1','key-1','hash','Gast','0123456789',4,'2026-12-30T18:00:00.000Z');
  INSERT INTO form_submissions(id,name,message) VALUES ('form-1','Gast','Hallo');
  INSERT INTO media(id,filename,mime,bytes,width,height,alt,data) VALUES
    ('photo','pho.webp','image/webp',3,8,8,'{}',x'010203'),('unused','tee.webp','image/webp',3,8,8,'{}',x'040506');
  INSERT INTO media_usage(media_id,kind,source_id) VALUES
    ('photo','menu','suppen-001'),('photo','page','home'),('photo','post','post-1'),('photo','announcement','notice-1');
  INSERT INTO pages(id,slug,title,status) VALUES ('page-1','home','{}','published'),('page-2','leer','{}','draft');
  INSERT INTO page_blocks(id,page_id,type,sort,data) VALUES
    ('block-1','page-1','hero',0,'{"mediaId":"photo"}'),('block-2','page-1','text',1,'{}');
  INSERT INTO posts(id,slug,title,excerpt,body,cover_media_id,seo_title,seo_description) VALUES
    ('post-1','neu','{}','{}','{}','photo','{}','{}');
  INSERT INTO announcements(id,kind,content,media_id) VALUES ('notice-1','popup','{}','photo');`;

try {
  const before = await database(async (sql) => {
    await sql(readFileSync('worker/schema.sql', 'utf8') + old);
    return everything(sql);
  });
  for (const table of Object.keys(before).filter((x) => x !== 'rate_limits'))
    assert.ok(before[table].length, `${table} needs a row to be worth checking`);

  const { root, dispose } = await startWorker(bindings, undefined, { folder });
  try {
    for (const action of ['restaurant', 'menu', 'posts', 'announcements'])
      assert.equal((await fetch(root + action)).status, 200, `${action} answers after the upgrade`);
  } finally {
    await dispose();
  }

  await database(async (sql) => {
    const after = await everything(sql);
    assert.ok(after.migrations.length > before.migrations.length, 'the upgrade went through');
    assert.deepEqual(await sql('PRAGMA foreign_key_check'), []);
    // Off the menu is `hidden` now, and `available` says whether a dish is sold out.
    before.menu_items.find((x) => x.id === 'tee-001')!.available = 1;
    assert.deepEqual(after.menu_items.map((x) => [x.id, x.hidden]).sort(), [['suppen-001', 0], ['tee-001', 1]]);
    for (const [table, rows] of Object.entries(before))
      for (const row of rows) {
        const kept = after[table].some((x) => Object.keys(row).every((k) => !(k in x) || isDeepStrictEqual(x[k], row[k])));
        assert.ok(kept, `${table} lost or changed ${JSON.stringify(row)}`);
      }
  });
  console.log(JSON.stringify({ check: 'upgrade', pass: true }));
} finally {
  rmSync(folder, { recursive: true, force: true });
}
