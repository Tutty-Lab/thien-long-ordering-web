import {Pool} from 'pg';
import * as mysql from './mysql.js';
let pool:Pool|undefined;
const isMysql=()=>process.env.DATABASE_URL?.startsWith('mysql://');

export async function sql(strings:TemplateStringsArray,...values:unknown[]):Promise<any>{
 if(isMysql())return mysql.sql(strings,...values);
 if(!pool){
  if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:3,idleTimeoutMillis:10000,connectionTimeoutMillis:7000});
 }
 const query=strings.reduce((text,part,i)=>text+'$'+i+part);
 const result=await pool.query(query,values);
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

export async function recordHit(key:string):Promise<number>{
 if(isMysql()){
  await sql`INSERT INTO rate_limits(\`key\`,hits,expires_at) VALUES(${key},1,NOW()+INTERVAL 5 MINUTE)
    ON DUPLICATE KEY UPDATE hits=IF(expires_at<NOW(),1,hits+1),
    expires_at=IF(expires_at<NOW(),NOW()+INTERVAL 5 MINUTE,expires_at)`;
  const [row]=await sql`SELECT hits FROM rate_limits WHERE \`key\`=${key}`;
  return Number(row.hits);
 }
 const [row]=await sql`INSERT INTO rate_limits(key,hits,expires_at) VALUES(${key},1,now()+interval '5 minutes')
   ON CONFLICT(key) DO UPDATE SET hits=CASE WHEN rate_limits.expires_at<now() THEN 1 ELSE rate_limits.hits+1 END,
   expires_at=CASE WHEN rate_limits.expires_at<now() THEN now()+interval '5 minutes' ELSE rate_limits.expires_at END
   RETURNING hits`;
 return Number(row.hits);
}

export async function endPool(){await mysql.endPool();await pool?.end();pool=undefined}
