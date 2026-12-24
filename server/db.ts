import {AsyncLocalStorage} from 'node:async_hooks';
import {Pool} from 'pg';
import * as mysql from './mysql.js';
let pool:Pool|undefined;
const isMysql=()=>process.env.DATABASE_URL?.startsWith('mysql://');

const active=new AsyncLocalStorage<{query:(text:string,args:unknown[])=>Promise<any>}>();
export async function transaction<T>(work:()=>Promise<T>):Promise<T>{
 if(active.getStore())return work();
 const conn:{query:(text:string,values?:any[])=>Promise<any>;release:()=>void}=isMysql()?await mysql.getPool().getConnection():await postgres().connect();
 try{
  await conn.query('BEGIN');
  const result=await active.run({query:(text,args)=>conn.query(text,args)},work);
  await conn.query('COMMIT');
  return result;
 }catch(e){await conn.query('ROLLBACK');throw e}
 finally{conn.release()}
}
function postgres(){
 if(!pool){
  if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:3,idleTimeoutMillis:10000,connectionTimeoutMillis:7000});
 }
 return pool;
}
export async function sql(strings:TemplateStringsArray,...values:unknown[]):Promise<any>{
 const session=active.getStore();
 if(isMysql())return session?(await session.query(strings.join('?'),values))[0]:mysql.sql(strings,...values);
 const query=strings.reduce((text,part,i)=>text+'$'+i+part);
 const result=await (session??postgres()).query(query,values);
 return result.fields.length ? result.rows : {affectedRows:result.rowCount};
}

// Each API write runs in autocommit. Only a unique-key conflict is a no-op.
export async function insertOnce(strings:TemplateStringsArray,...values:unknown[]){
 try{return await sql(strings,...values)}
 catch(error){
  const code=(error as {code?:string}).code;
  if(code==='23505'||code==='ER_DUP_ENTRY')return {affectedRows:0};
  throw error;
 }
}

export async function recordHit(key:string,windowSeconds=300){
 if(isMysql())return transaction(async()=>{
  await sql`INSERT INTO rate_limits(\`key\`,hits,expires_at) VALUES(${key},1,NOW()+INTERVAL ${windowSeconds} SECOND)
    ON DUPLICATE KEY UPDATE hits=IF(expires_at<=NOW(),1,hits+1),
    expires_at=IF(expires_at<=NOW(),NOW()+INTERVAL ${windowSeconds} SECOND,expires_at)`;
  const [row]=await sql`SELECT hits, TIMESTAMPDIFF(SECOND,NOW(),expires_at) AS remaining FROM rate_limits WHERE \`key\`=${key}`;
  return {hits:Number(row.hits),retryAfter:Math.max(1,Number(row.remaining))};
 });
 const [row]=await sql`INSERT INTO rate_limits(key,hits,expires_at) VALUES(${key},1,now()+(${windowSeconds}*interval '1 second'))
   ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.expires_at<=now() THEN 1 ELSE rate_limits.hits+1 END,
   expires_at=CASE WHEN rate_limits.expires_at<=now() THEN now()+(${windowSeconds}*interval '1 second') ELSE rate_limits.expires_at END
   RETURNING hits, ceil(extract(epoch FROM expires_at-now())) AS remaining`;
 return {hits:Number(row.hits),retryAfter:Math.max(1,Number(row.remaining))};
}

export async function endPool(){await mysql.endPool();await pool?.end();pool=undefined}
