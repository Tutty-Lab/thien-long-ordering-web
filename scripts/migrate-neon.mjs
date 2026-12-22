import {readFile} from 'node:fs/promises';
import {Client} from 'pg';

const connectionString=process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
if(!connectionString?.match(/^postgres(ql)?:\/\//))throw Error('PostgreSQL binding required');
if(process.env.VERCEL_ENV!=='production'){
 const target=new URL(connectionString);
 if(target.hostname!=='127.0.0.1'||target.pathname!=='/tl_fulfillment_test')throw Error('Expected disposable test database');
}
const db=new Client({connectionString,connectionTimeoutMillis:12000});
try{
 await db.connect();
 await db.query("BEGIN; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='15s'");
 for(const file of ['001_neon.sql','002_admin.sql','003_promotions.sql','004_vercel_fulfillment.sql','009_media.sql','010_reservations.sql','011_pages.sql','012_posts.sql','013_forms.sql','014_announcements.sql','015_admin_credentials.sql']){
  const migration=await readFile('db/'+file,'utf8');
  await db.query(migration.replace(/^(BEGIN|COMMIT);\s*$/gm,''));
 }
 await importCatalog(db);
 const {rows}=await db.query('SELECT count(*)::int AS available FROM menu_items WHERE available');
 console.log('Available menu entries:',rows[0].available);
 await db.query('COMMIT');
}catch(e){
 await db.query('ROLLBACK').catch(()=>{});
 console.error('Schema preparation failed',e.code||e.name);
 process.exitCode=1;
}finally{await db.end()}

// The marker and all new rows commit together. Later builds respect admin deletions.
async function importCatalog(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS catalog_imports (
    version text PRIMARY KEY, imported_at timestamptz NOT NULL DEFAULT now()
  )`);
  const marker = await db.query(`INSERT INTO catalog_imports(version)
    VALUES ('005_catalog') ON CONFLICT DO NOTHING`);
  if (!marker.rowCount) return;

  const catalog = JSON.parse(await readFile('db/005_catalog.json', 'utf8'));
  if (catalog.length !== 261 || new Set(catalog.map(x => x.id)).size !== 261) {
    throw Error('Invalid catalog');
  }
  const result = await db.query(`
    WITH inserted AS (
      INSERT INTO menu_items(id, name, category, description, image, price_cents, sale_cents)
      SELECT id, name, category, description, image, price_cents, sale_cents
      FROM jsonb_to_recordset($1::jsonb) AS item(
        id text, name text, category text, description text, image text,
        price_cents integer, sale_cents integer
      )
      ON CONFLICT (id) DO NOTHING
      RETURNING category
    ), categories AS (
      INSERT INTO menu_categories(name) SELECT DISTINCT category FROM inserted
      ON CONFLICT (name) DO NOTHING
    )
    SELECT count(*)::int AS added FROM inserted
  `, [JSON.stringify(catalog)]);
  console.log('New menu entries:', result.rows[0].added);
}
