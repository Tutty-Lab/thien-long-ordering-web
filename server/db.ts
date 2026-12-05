import mysql from 'mysql2/promise';

// Single shared pool. DATABASE_URL is a mysql:// connection string (local Docker in dev,
// Hostinger MySQL in production). TINYINT(1) is surfaced as a real boolean so callers keep
// using true/false; dates are read/written as UTC (timezone 'Z').
let pool:mysql.Pool|null=null;
export function getPool():mysql.Pool{
 if(!pool){
  const url=process.env.DATABASE_URL;
  if(!url)throw new Error('DATABASE_URL required');
  pool=mysql.createPool({
   uri:url,
   timezone:'Z',
   dateStrings:false,
   connectionLimit:10,
   // MySQL 8.4 defaults to caching_sha2_password; allow key retrieval for non-TLS links
   // (loopback dev, or a trusted private link to Hostinger MySQL). Prefer TLS in production.
   allowPublicKeyRetrieval:true,
   typeCast(field,next){
    if(field.type==='TINY'&&field.length===1){const v=field.string();return v===null?null:v==='1';}
    return next();
   },
  });
 }
 return pool;
}

// Tagged-template query. `${value}` becomes a bound `?` parameter.
// Returns rows for SELECT, or a ResultSetHeader (affectedRows/insertId) for writes.
export async function sql(strings:TemplateStringsArray,...values:unknown[]):Promise<any>{
 const text=strings.join('?');
 const [result]=await getPool().query(text,values);
 return result;
}

export async function endPool():Promise<void>{if(pool){await pool.end();pool=null;}}
