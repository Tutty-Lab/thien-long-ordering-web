import {Pool} from 'pg';
let pool:Pool|undefined;

export async function sql(strings:TemplateStringsArray,...values:unknown[]):Promise<any>{
 if(!pool){
  if(!process.env.DATABASE_URL)throw Error('DATABASE_URL required');
  pool=new Pool({connectionString:process.env.DATABASE_URL,max:3,idleTimeoutMillis:10000,connectionTimeoutMillis:7000});
 }
 const query=strings.reduce((text,part,i)=>text+'$'+i+part);
 const result=await pool.query(query,values);
 return result.fields.length ? result.rows : {affectedRows:result.rowCount};
}

export async function endPool(){await pool?.end();pool=undefined}
