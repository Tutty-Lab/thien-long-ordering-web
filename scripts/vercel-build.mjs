import {readFile,access} from 'node:fs/promises';
import {Client} from 'pg';
for(const page of ['index.html','app.html','online-bestellen/index.html','speisekarte/index.html'])await access('web/'+page);
const connectionString=process.env.DATABASE_URL_UNPOOLED||process.env.DATABASE_URL;
if(!connectionString?.match(/^postgres(ql)?:\/\//))throw Error('PostgreSQL binding required');
const db=new Client({connectionString,connectionTimeoutMillis:12000});
try{
 await db.connect();
 await db.query("BEGIN; SET LOCAL lock_timeout='4s'; SET LOCAL statement_timeout='15s'");
 for(const file of ['001_neon.sql','002_admin.sql','003_promotions.sql','004_vercel_fulfillment.sql']){
  const migration=await readFile('db/'+file,'utf8');
  await db.query(migration.replace(/^(BEGIN|COMMIT);\s*$/gm,''));
 }
 const {rows}=await db.query('SELECT count(*)::int AS available FROM menu_items WHERE available');
 console.log('Available menu entries:',rows[0].available);
 await db.query('COMMIT');
}catch(e){
 console.error('Schema preparation failed',e.code||e.name);
 process.exitCode=1;
}finally{await db.end()}
