import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import handler from '../api/index.js';
import {session} from '../server/security.js';
import {endPool,sql} from '../server/db.js';

const url=new URL(process.env.DATABASE_URL!);
assert.equal(url.hostname,'127.0.0.1');
assert.equal(url.pathname,'/tl_fulfillment_test');
process.env.SESSION_SECRET=randomUUID();
async function call(action:string,body?:Record<string,unknown>){
 let status=200, data:any;
 const response={setHeader(){},status(n:number){status=n;return response},json(value:unknown){data=value;return response}};
 const cookies=body?{}:{tl_admin:session(process.env.SESSION_SECRET!)};
 await handler({query:{action},method:body?'POST':'GET',headers:{host:'localhost'},cookies,body:body??{}} as Parameters<typeof handler>[0],response as unknown as Parameters<typeof handler>[1]);
 return {status,data};
}
try{
 const [item]=await sql`SELECT id FROM menu_items WHERE available=true LIMIT 1`;
 const items=[{id:item.id,quantity:1,note:'Ít cay'}];
 const pickup=await call('orders',{key:randomUUID(),mode:'pickup',name:'Test',phone:'12345678',items});
 const order={key:randomUUID(),mode:'table',tableNumber:'A2',items};
 const table=await call('orders',order);
 assert.equal(pickup.status,201);
 assert.equal(table.status,201);
 assert.equal((await call('orders',order)).data.id,table.data.id);
 assert.equal((await call('orders',{...order,tableNumber:'A3'})).status,409);
 const admin=await call('admin-orders');
 assert.equal(admin.status,200);
 const saved=admin.data.find((row:{id:string})=>row.id===table.data.id);
 assert.equal(saved.tableNumber,'A2');
 assert.equal(saved.items[0].note,'Ít cay');
 assert.equal(admin.data.find((row:{id:string})=>row.id===pickup.data.id).tableNumber,null);
 console.log(JSON.stringify({pickup:true,table:true,notes:true,idempotency:true,admin:true}));
}finally{await endPool()}
