import {normalizeImage} from '../server/image.js';
import type { IncomingMessage,ServerResponse } from 'node:http';
import {ApiError} from '../server/feature-types.js';
import {feature} from '../server/features.js';
import {linkMedia} from '../server/media.js';
import {transaction} from '../server/db.js';
export type VercelRequest=Pick<IncomingMessage,'headers'|'method'> & {query:Record<string,string|string[]|undefined>;cookies:Record<string,string|undefined>;body:Record<string,unknown>};
export type VercelResponse=ServerResponse & {status(code:number):VercelResponse;json(body:unknown):VercelResponse};
import { createHash,randomUUID } from 'node:crypto';
import { z } from 'zod';
import { availabilityInput,menuInput,categoryInput,categoryUpdateInput,restaurantInput,promotionInput,optionGroupInput } from '../server/admin-contracts.js';
import { priceOptions,type OptionGroup } from '../server/options.js';
import { orderInput } from '../server/contracts.js';
import { berlinParts,berlinHour,berlinDayRangeUtc,pickAutoPromotion,isCategoryOpen,isAcceptingNow,type Promotion,type MenuCategory,type AcceptWindow } from '../server/promotions.js';
async function loadOptionGroups():Promise<Map<string,OptionGroup>>{
 const groups=await sql`SELECT id,name,min_select AS "minSelect",max_select AS "maxSelect" FROM option_groups ORDER BY position,name`;
 const opts=await sql`SELECT id,group_id AS "groupId",name,price_cents FROM options ORDER BY position,name`;
 const map=new Map<string,OptionGroup>();
 for(const g of groups as any[])map.set(g.id,{id:g.id,name:g.name,minSelect:Number(g.minSelect),maxSelect:Number(g.maxSelect),options:[]});
 for(const o of opts as any[]){const g=map.get(o.groupId);if(g)g.options.push({id:o.id,name:o.name,price_cents:Number(o.price_cents)});}
 return map;
}
async function itemGroups():Promise<Map<string,OptionGroup[]>>{
 const links=await sql`SELECT item_id AS "itemId",group_id AS "groupId" FROM item_option_groups ORDER BY position`;
 const groups=await loadOptionGroups();const map=new Map<string,OptionGroup[]>();
 for(const l of links as any[]){const g=groups.get(l.groupId);if(g){const arr=map.get(l.itemId)||[];arr.push(g);map.set(l.itemId,arr);}}
 return map;
}
async function itemGroupIds():Promise<Map<string,string[]>>{
 const links=await sql`SELECT item_id AS "itemId",group_id AS "groupId" FROM item_option_groups ORDER BY position`;
 const map=new Map<string,string[]>();for(const l of links as any[]){const a=map.get(l.itemId)||[];a.push(l.groupId);map.set(l.itemId,a);}return map;
}
async function setItemGroups(itemId:string,groupIds:string[]):Promise<void>{
 await sql`DELETE FROM item_option_groups WHERE item_id=${itemId}`;
 let pos=0;for(const gid of groupIds)await insertOnce`INSERT INTO item_option_groups(item_id,group_id,position) VALUES(${itemId},${gid},${pos++})`;
}
async function acceptingNow():Promise<boolean>{const r=(await sql`SELECT accepting,accept_schedule AS "acceptSchedule" FROM restaurant_settings WHERE id=1`)[0] as any;return isAcceptingNow({accepting:!!r?.accepting,acceptSchedule:Array.isArray(r?.acceptSchedule)?r.acceptSchedule as AcceptWindow[][]:null},berlinParts());}
// Names of categories orderable right now (not hidden, and inside their Berlin schedule window).
async function openCategoryNames():Promise<Set<string>>{
 const rows=await sql`SELECT name,hidden,schedule_enabled AS "scheduleEnabled",days,from_time AS "fromTime",to_time AS "toTime" FROM menu_categories`;
 const now=berlinParts();
 return new Set((rows as MenuCategory[]).filter(c=>isCategoryOpen({...c,days:Array.isArray(c.days)?c.days:[]},now)).map(c=>c.name));
}
import { sql, insertOnce, recordHit } from '../server/db.js';
import { adminConfigured,equal,session,valid } from '../server/security.js';
import { matchesPassword, readCredential, replacePassword, signingKey } from '../server/admin-password.js';
export function createHandler(options:{allowedOrigins?:string[];worker?:{SESSION_SECRET?:string;ADMIN_PASSWORD?:string}}={}){
 return async function handler(req:VercelRequest,res:VercelResponse){
 const correlationId=randomUUID();res.setHeader('Cache-Control','no-store');res.setHeader('X-Request-ID',correlationId);
 const action=String(req.query.action||'');
 const config=options.worker??process.env;
 const secret=config.SESSION_SECRET||'';
 const token=req.cookies?.tl_admin;
 const password=config.ADMIN_PASSWORD||'';
 try{
  if(req.method!=='GET'&&req.headers.origin&&req.headers.origin!==`https://${req.headers.host}`&&req.headers.origin!==`http://${req.headers.host}`&&!options.allowedOrigins?.includes(req.headers.origin))return res.status(403).json({error:'Origin rejected'});
  const needsSession=action==='session'||action.startsWith('admin-');
  const credential=needsSession&&token&&secret.length>=32 ? await readCredential() : undefined;
  const authenticated=!!token&&secret.length>=32&&valid(token,signingKey(secret,credential));
  if(action==='session'&&req.method==='GET')return res.status(200).json({authenticated});
  if(action.startsWith('admin-')&&!authenticated)return res.status(401).json({error:'Authentication required'});
  if(!options.worker&&!process.env.DATABASE_URL)return res.status(503).json({error:'Database unavailable'});
  // Fixed five-minute windows. Keep admin reads and writes separate from customer traffic.
  const limit=async(bucket:string,max:number)=>{
   const key=createHash('sha256').update(bucket+':'+String(req.headers['x-real-ip']||'unknown')).digest('hex');
   const {hits,retryAfter}=await recordHit(key);
   res.setHeader('RateLimit-Limit',String(max));
   res.setHeader('RateLimit-Remaining',String(Math.max(0,max-hits)));
   res.setHeader('RateLimit-Reset',String(retryAfter));
   if(hits<=max)return true;
   res.setHeader('Retry-After',String(retryAfter));
   return false;
  };
  if(action.startsWith('admin-')&&action!=='admin-password'){
   const write=['POST','PUT','PATCH','DELETE'].includes(req.method??'');
   if(write&&!await limit('admin-write',180))return res.status(429).json({error:'Too many changes'});
   if(!write&&action==='admin-report'&&!await limit('admin-report',30))return res.status(429).json({error:'Too many reports'});
  }
  if(req.method==='POST'&&['reservations','contact'].includes(action)&&!await limit(action,10))return res.status(429).json({error:'Too many requests'});
  if(await feature(req,res))return;
  if(action==='login'&&req.method==='POST'){
   if(!await limit('login',10))return res.status(429).json({error:'Too many attempts'});
   if(!adminConfigured(password,secret))return res.status(503).json({error:'Admin not configured'});
   const current=await readCredential();
   if(!equal(String(req.body?.username||''),'admin')||typeof req.body?.password!=='string'||!await matchesPassword(req.body.password,password,current))return res.status(401).json({error:'Invalid credentials'});
   res.setHeader('Set-Cookie',`tl_admin=${session(signingKey(secret,current))}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=28800`);return res.json({authenticated:true});
  }
  if(action==='admin-password'){
   if(req.method!=='POST')return res.status(405).json({error:'Method not allowed'});
   if(!adminConfigured(password,secret))return res.status(503).json({error:'Admin not configured'});
   if(!await limit('change-password',5))return res.status(429).json({error:'Too many attempts'});
   const input=z.object({currentPassword:z.string().min(1),newPassword:z.string().min(6).max(256)}).strict().safeParse(req.body);
   if(!input.success||!input.data.newPassword.trim())return res.status(400).json({error:'Invalid new password'});
   const {currentPassword,newPassword}=input.data;
   if(!await matchesPassword(currentPassword,password,credential))return res.status(403).json({error:'Invalid current password'});
   if(equal(currentPassword,newPassword))return res.status(400).json({error:'Password unchanged'});
   if(!await replacePassword(newPassword,password,credential))return res.status(409).json({error:'Credentials changed'});
   res.setHeader('Set-Cookie','tl_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0');
   return res.json({ok:true});
  }
  if(action==='logout'&&req.method==='POST'){res.setHeader('Set-Cookie','tl_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0');return res.json({ok:true})}
  if(action==='image'&&req.method==='GET'){
   const id=z.string().min(1).max(60).safeParse(req.query.id);if(!id.success)return res.status(400).json({error:'Invalid image ID'});
   const rows=await sql`SELECT image FROM menu_items WHERE id=${id.data} AND available=true`;
   const match=/^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(rows[0]?.image||''));
   if(!match)return res.status(404).json({error:'Image unavailable'});
   res.setHeader('Content-Type','image/'+match[1]);res.setHeader('X-Content-Type-Options','nosniff');res.end(Buffer.from(match[2],'base64'));return;
  }
  if(action==='menu'&&req.method==='GET'){const open=await openCategoryNames();const ig=await itemGroups();const rows=await sql`SELECT * FROM menu_items WHERE available=true ORDER BY id`;return res.json((rows as any[]).filter(x=>open.has(x.category)).map((x:any)=>({id:x.id,name:x.name,category:x.category,description:x.description,image:x.image.startsWith('data:')?'/api/index?action=image&id='+encodeURIComponent(x.id):x.image,price:Number(x.price_cents)/100,sale:x.sale_cents===null?null:Number(x.sale_cents)/100,optionGroups:ig.get(x.id)||[],i18n:x.i18n??null})))}
  if(action==='restaurant'&&req.method==='GET'){const r=(await sql`SELECT name,address,phone,preparation_minutes,accepting,accept_schedule AS "acceptSchedule" FROM restaurant_settings WHERE id=1`)[0] as any;const now=berlinParts();return res.json({name:r.name,address:r.address,phone:r.phone,preparation_minutes:r.preparation_minutes,acceptSchedule:Array.isArray(r.acceptSchedule)?r.acceptSchedule:null,acceptingNow:isAcceptingNow({accepting:!!r.accepting,acceptSchedule:Array.isArray(r.acceptSchedule)?r.acceptSchedule:null},now)});}
  if(action==='admin-summary'&&req.method==='GET'){
   const parsed=z.iso.date().safeParse(req.query.date);if(!parsed.success)return res.status(400).json({error:'Invalid date'});
   const {start,end}=berlinDayRangeUtc(parsed.data);
   const rows=await sql`SELECT created_at,status,total_cents FROM orders WHERE created_at>=${start} AND created_at<${end}`;
   const map=new Map<string,{hour:number;status:string;count:number;total_cents:number}>();
   for(const o of rows as any[]){const hour=berlinHour(new Date(o.created_at));const k=hour+'|'+o.status;const cur=map.get(k)||{hour,status:o.status,count:0,total_cents:0};cur.count++;cur.total_cents+=Number(o.total_cents);map.set(k,cur);}
   return res.json([...map.values()].sort((a,b)=>a.hour-b.hour||a.status.localeCompare(b.status)));
  }
  if(action==='admin-menu'){
   if(req.method==='PATCH'){const parsed=availabilityInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid availability'});const exists=await sql`SELECT 1 FROM menu_items WHERE id=${parsed.data.id}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE menu_items SET available=${parsed.data.available} WHERE id=${parsed.data.id}`;return res.status(200).json({ok:true})}
   if(req.method==='GET'){const gi=await itemGroupIds();const rows=await sql`SELECT * FROM menu_items ORDER BY category,id`;return res.json((rows as any[]).map(r=>({...r,optionGroupIds:gi.get(r.id)||[]})));}
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=menuInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid menu item'});
    const x=parsed.data;
    try{x.image=await normalizeImage(x.image)}catch{return res.status(400).json({error:'Invalid image. Use PNG, JPEG or WebP up to 128 KB.'})}
    const code=await transaction(async()=>{
    const cat=await sql`SELECT 1 FROM menu_categories WHERE name=${x.category}`;
    if(req.method==='POST'){
     if(!cat.length)return 409;
     const r=await insertOnce`INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,available,i18n) VALUES(${x.id},${x.name},${x.category},${x.description},${x.image},${x.price_cents},${x.sale_cents},${x.available},${x.i18n===null?null:JSON.stringify(x.i18n)})`;
     if(!r.affectedRows)return 409;
     await linkMedia('menu',x.id,x.image.startsWith('/api/')?[x.image.split('&id=')[1]]:[]);
     await setItemGroups(x.id,x.optionGroupIds);
     return 201;
    }
    if(!cat.length)return 404;
    const exists=await sql`SELECT 1 FROM menu_items WHERE id=${x.id}`;if(!exists.length)return 404;
    await sql`UPDATE menu_items SET name=${x.name},category=${x.category},description=${x.description},image=${x.image},price_cents=${x.price_cents},sale_cents=${x.sale_cents},i18n=${x.i18n===null?null:JSON.stringify(x.i18n)} WHERE id=${x.id}`;
    await linkMedia('menu',x.id,x.image.startsWith('/api/')?[x.image.split('&id=')[1]]:[]);
    await setItemGroups(x.id,x.optionGroupIds);
    return 200;
    });
    return res.status(code).json({ok:code<300});
   }
  }
  if(action==='admin-categories'){
   if(req.method==='GET')return res.json(await sql`SELECT name,hidden,schedule_enabled AS "scheduleEnabled",days,from_time AS "fromTime",to_time AS "toTime" FROM menu_categories ORDER BY name`);
   if(req.method==='POST'){const parsed=categoryInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid category'});const r=await insertOnce`INSERT INTO menu_categories(name) VALUES(${parsed.data.name})`;return res.status(r.affectedRows?201:409).json({ok:!!r.affectedRows})}
   if(req.method==='PATCH'){const parsed=categoryUpdateInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid category'});const x=parsed.data;const exists=await sql`SELECT 1 FROM menu_categories WHERE name=${x.name}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE menu_categories SET hidden=${x.hidden},schedule_enabled=${x.scheduleEnabled},days=${JSON.stringify(x.days)},from_time=${x.fromTime},to_time=${x.toTime} WHERE name=${x.name}`;return res.status(200).json({ok:true})}
  }
  if(action==='admin-option-groups'){
   if(req.method==='GET')return res.json([...(await loadOptionGroups()).values()]);
   if(req.method==='DELETE'){const parsed=z.object({id:z.string().min(1).max(60)}).strict().safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid group'});const gid=parsed.data.id;await sql`DELETE FROM options WHERE group_id=${gid}`;await sql`DELETE FROM item_option_groups WHERE group_id=${gid}`;const r=await sql`DELETE FROM option_groups WHERE id=${gid}`;return res.status(r.affectedRows?200:404).json({ok:!!r.affectedRows})}
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=optionGroupInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid option group'});
    const g=parsed.data;
    if(req.method==='POST'){const r=await insertOnce`INSERT INTO option_groups(id,name,min_select,max_select) VALUES(${g.id},${g.name},${g.minSelect},${g.maxSelect})`;if(!r.affectedRows)return res.status(409).json({ok:false});}
    else{const exists=await sql`SELECT 1 FROM option_groups WHERE id=${g.id}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE option_groups SET name=${g.name},min_select=${g.minSelect},max_select=${g.maxSelect} WHERE id=${g.id}`;}
    await sql`DELETE FROM options WHERE group_id=${g.id}`;
    let pos=0;for(const o of g.options)await sql`INSERT INTO options(id,group_id,name,price_cents,position) VALUES(${o.id},${g.id},${o.name},${o.price_cents},${pos++})`;
    return res.status(req.method==='POST'?201:200).json({ok:true});
   }
  }
  if(action==='admin-settings'){
   if(req.method==='GET'){const r=(await sql`SELECT name,address,phone,preparation_minutes,accepting,accept_schedule AS "acceptSchedule" FROM restaurant_settings WHERE id=1`)[0] as any;return res.json({name:r.name,address:r.address,phone:r.phone,preparation_minutes:r.preparation_minutes,accepting:!!r.accepting,acceptSchedule:Array.isArray(r.acceptSchedule)?r.acceptSchedule:null});}
   if(req.method==='PUT'){const parsed=restaurantInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid restaurant settings'});const x=parsed.data;await sql`UPDATE restaurant_settings SET name=${x.name},address=${x.address},phone=${x.phone},preparation_minutes=${x.preparation_minutes},accepting=${x.accepting},accept_schedule=${x.acceptSchedule===null?null:JSON.stringify(x.acceptSchedule)} WHERE id=1`;return res.status(200).json({ok:true})}
  }
  if(action==='admin-promotions'){
   if(req.method==='GET')return res.json(await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",exclusive,display,days,from_time AS "fromTime",to_time AS "toTime",coupon,active,used FROM promotions ORDER BY created_at DESC`);
   if(req.method==='PATCH'){const parsed=z.object({id:z.string().min(1).max(60),active:z.boolean()}).strict().safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid toggle'});const exists=await sql`SELECT 1 FROM promotions WHERE id=${parsed.data.id}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE promotions SET active=${parsed.data.active} WHERE id=${parsed.data.id}`;return res.status(200).json({ok:true})}
   if(req.method==='DELETE'){const parsed=z.object({id:z.string().min(1).max(60)}).strict().safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid promotion'});const r=await sql`DELETE FROM promotions WHERE id=${parsed.data.id}`;return res.status(r.affectedRows?200:404).json({ok:!!r.affectedRows})}
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=promotionInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid promotion'});
    const x=parsed.data;
    if(req.method==='POST'){
     const r=await insertOnce`INSERT INTO promotions(id,name,description,type,percent,amount_cents,min_order_cents,order_mode,customer,once_per_customer,exclusive,display,days,from_time,to_time,coupon,active) VALUES(${x.id},${x.name},${x.description},${x.type},${x.percent},${x.amount_cents},${x.min_order_cents},${x.orderMode},${x.customer},${x.oncePerCustomer},${x.exclusive},${x.display},${JSON.stringify(x.days)},${x.fromTime},${x.toTime},${x.coupon},${x.active})`;
     return res.status(r.affectedRows?201:409).json({ok:!!r.affectedRows});
    }
    const exists=await sql`SELECT 1 FROM promotions WHERE id=${x.id}`;if(!exists.length)return res.status(404).json({ok:false});
    await sql`UPDATE promotions SET name=${x.name},description=${x.description},type=${x.type},percent=${x.percent},amount_cents=${x.amount_cents},min_order_cents=${x.min_order_cents},order_mode=${x.orderMode},customer=${x.customer},once_per_customer=${x.oncePerCustomer},exclusive=${x.exclusive},display=${x.display},days=${JSON.stringify(x.days)},from_time=${x.fromTime},to_time=${x.toTime},coupon=${x.coupon},active=${x.active} WHERE id=${x.id}`;
    return res.status(200).json({ok:true});
   }
  }
  if(action==='promotions'&&req.method==='GET'){
   return res.json(await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",display,days,from_time AS "fromTime",to_time AS "toTime",active FROM promotions WHERE active=true AND customer='any' AND display IN ('always','limited') AND type IN ('cart_percent','cart_amount') AND order_mode IN ('any','pickup')`);
  }
  if(action==='orders'&&req.method==='POST'){
   const parsed=orderInput.safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid order'});
   const input=parsed.data,hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
   const previous=await sql`SELECT id,total_cents,request_hash FROM orders WHERE idempotency_key=${input.key}`;
   if(previous.length){if(previous[0].request_hash!==hash)return res.status(409).json({error:'Idempotency conflict'});return res.json({id:previous[0].id,total:Number(previous[0].total_cents)/100})}
   if(!await limit('order',10))return res.status(429).json({error:'Too many orders'});
   if(!await acceptingNow())return res.status(409).json({error:'Not accepting orders'});
   const open=await openCategoryNames();
   const catalog=(await sql`SELECT id,name,category,COALESCE(sale_cents,price_cents) AS price FROM menu_items WHERE available=true`).filter((x:any)=>open.has(x.category));
   const ig=await itemGroups();
   const lines:{id:string;name:string;quantity:number;unitCents:number;note?:string;options:{id:string;name:string;price_cents:number}[]}[]=[];
   for(const i of input.items){
    const item=catalog.find((x:any)=>x.id===i.id);if(!item)return res.status(400).json({error:'Item unavailable'});
    const priced=priceOptions(ig.get(i.id)||[],i.options||[]);
    if('error' in priced)return res.status(400).json({error:priced.error});
    lines.push({id:i.id,name:item.name,quantity:i.quantity,unitCents:Number(item.price)+priced.surchargeCents,options:priced.snapshot,...(i.note?{note:i.note}:{})});
   }
   const subtotal=lines.reduce((sum,x)=>sum+x.unitCents*x.quantity,0),id=randomUUID();
   let candidates=(await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",exclusive,display,days,from_time AS "fromTime",to_time AS "toTime",coupon,active,used FROM promotions WHERE active=true`) as unknown as Promotion[];
   if(input.mode==='table')candidates=candidates.filter(p=>p.customer==='any'&&!p.oncePerCustomer);
   if(candidates.some(p=>p.customer!=='any'||p.oncePerCustomer)){
    const returning=(await sql`SELECT 1 FROM orders WHERE phone=${input.phone} LIMIT 1`).length>0;
    const usedIds=candidates.some(p=>p.oncePerCustomer)?(await sql`SELECT DISTINCT promotion_id FROM orders WHERE phone=${input.phone} AND promotion_id IS NOT NULL`).map((r:any)=>String(r.promotion_id)):[];
    candidates=candidates.filter(p=>(p.customer==='any'||(p.customer==='new'?!returning:returning))&&!(p.oncePerCustomer&&usedIds.includes(p.id)));
   }
   const nowBerlin=berlinParts();
   const best=pickAutoPromotion(candidates,{day:nowBerlin.day,time:nowBerlin.time,subtotalCents:subtotal,orderMode:input.mode??'pickup'});
   const discount=best?best.discountCents:0,total=subtotal-discount;
   await insertOnce`INSERT INTO orders(id,idempotency_key,request_hash,customer_name,phone,address,table_number,note,items,total_cents,discount_cents,promotion_id) VALUES(${id},${input.key},${hash},${input.name},${input.phone},${input.address},${input.tableNumber??null},${input.note},${JSON.stringify(lines)},${total},${discount},${best?best.promo.id:null})`;
   const row=(await sql`SELECT id,total_cents,request_hash FROM orders WHERE idempotency_key=${input.key}`)[0];
   if(row.request_hash!==hash)return res.status(409).json({error:'Idempotency conflict'});
   if(best&&row.id===id)await sql`UPDATE promotions SET used=used+1 WHERE id=${best.promo.id}`;
   return res.status(201).json({id:row.id,total:Number(row.total_cents)/100,discount:discount/100});
  }
  if(action==='admin-orders'&&authenticated){
   if(req.method==='GET')return res.json(await sql`SELECT id,customer_name,phone,address,table_number AS "tableNumber",note,items,total_cents,status,created_at FROM orders ORDER BY created_at DESC LIMIT 200`);
   if(req.method==='PATCH'){const parsed=z.object({id:z.uuid(),status:z.enum(['NEW','PREPARING','READY','DONE','CANCELLED'])}).safeParse(req.body);if(!parsed.success)return res.status(400).json({error:'Invalid status or order ID'});const {id,status}=parsed.data;const exists=await sql`SELECT 1 FROM orders WHERE id=${id}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE orders SET status=${status} WHERE id=${id}`;return res.status(200).json({ok:true})}
  }
  return res.status(action.startsWith('admin')?401:404).json({error:'Not available'});
 }catch(error){if(error instanceof ApiError)return res.status(error.status).json({error:error.message});console.error(JSON.stringify({correlationId,event:'request_failed',errorType:error instanceof Error?error.name:'Unknown'}));return res.status(503).json({error:'Service unavailable',correlationId})}
}
}
export default createHandler();
