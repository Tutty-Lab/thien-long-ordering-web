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
import { allergensInput,availabilityInput,menuInput,categoryInput,categoryUpdateInput,categoryRenameInput,restaurantInput,settingsPatch,promotionInput,optionGroupInput,menuOrderInput } from '../server/admin-contracts.js';
import { choosable,deleteCategory,deleteDish,inStock,itemGroupIds,itemGroups,lastPlace,loadOptionGroups,openCategoryNames,renameCategory,saveAllergens,saveMenuOrder,setItemGroups } from '../server/catalog.js';
import { rowId } from '../server/contracts.js';
import { kitchen } from '../server/kitchen.js';
import { berlinDate } from '../server/ordering.js';
import { ordering } from '../server/orders.js';
import { berlinHour,berlinDayRangeUtc } from '../server/promotions.js';
import { push } from '../server/push.js';
import { manifest,publicShop,readShop } from '../server/shop.js';
import { sql, insertOnce, recordHit } from '../server/db.js';
import { RATE_LIMIT_POLICIES, visitorOf, type RateLimitPolicyName } from '../server/rate-limit-policies.js';
import { errorBody, SECURITY_HEADERS, typeForStatus } from '../server/errors.js';
import { resolveRequestId, logRequestError } from '../server/logger.js';
import { computeETag, ifNoneMatchSatisfied } from '../server/etag.js';
import { DEFAULT_TENANT_ID, DEFAULT_TENANT_SLUG, isSharedHost, normalizeHost, sanitizeTenantRef, runWithTenant, tenantId, type Tenant } from '../server/tenant.js';
import { adminConfigured,equal,REMEMBER_SECONDS,session,SESSION_SECONDS,sessionCookie,valid } from '../server/security.js';
import { adminCookieName, matchesPassword, readCredential, replacePassword, signingKey } from '../server/admin-password.js';
import { superadmin } from '../server/superadmin.js';
export function createHandler(options:{allowedOrigins?:string[];metrics?:()=>Record<string,number>;worker?:{SESSION_SECRET?:string;ADMIN_PASSWORD?:string;PROVISION_SECRET?:string}}={}){
 return async function handler(req:VercelRequest,res:VercelResponse){
 const correlationId=resolveRequestId(req.headers['x-request-id']);res.setHeader('Cache-Control','no-store');res.setHeader('X-Request-ID',correlationId);
 for(const[header,value]of Object.entries(SECURITY_HEADERS))res.setHeader(header,value);
 const fail=(status:number,message:string)=>res.status(status).json(errorBody(typeForStatus(status),message));
 // Public cacheable GET: ETag + revalidation. 304 when If-None-Match still matches, else 200.
 const sendCacheable=(payload:unknown)=>{const etag=computeETag(JSON.stringify(payload));res.setHeader('ETag',etag);res.setHeader('Cache-Control','no-cache');if(ifNoneMatchSatisfied(req.headers['if-none-match'] as string|string[]|undefined,etag))return res.status(304).json(undefined);return res.status(200).json(payload);};
 const action=String(req.query.action||'');
 const config=options.worker??process.env;
 const secret=config.SESSION_SECRET||'';
 const password=config.ADMIN_PASSWORD||'';
 const adminAction=action.startsWith('admin-');
 try{
  if(req.method!=='GET'&&req.headers.origin&&req.headers.origin!==`https://${req.headers.host}`&&req.headers.origin!==`http://${req.headers.host}`&&!options.allowedOrigins?.includes(req.headers.origin))return fail(403,'Origin rejected');
  // No admin cookie of any shop: refuse before touching the database.
  if((adminAction||action==='session'&&req.method==='GET')&&(secret.length<32||!Object.keys(req.cookies??{}).some(name=>name.startsWith('tl_admin'))))
   return adminAction?fail(401,'Authentication required'):res.status(200).json({authenticated:false});
  if(!options.worker&&!process.env.DATABASE_URL)return fail(503,'Database unavailable');
  // --- Tenant resolution (Phase 1). An explicit override (x-tenant header / ?tenant=) wins and must
  // name a live tenant (404 otherwise); else the Host maps to a tenant domain. Only the shared hosts fall
  // back to the default tenant: any other address belongs to a shop that is switched off, removed or not
  // set up yet, and must not turn into the flagship and collect its orders. ---
  const tenantRef=sanitizeTenantRef(req.headers['x-tenant']??req.query.tenant);
  const findTenant=async(by:'ref'|'host',value:string):Promise<Tenant|null>=>{
   const rows=by==='ref'
    ? await sql`SELECT id,slug FROM tenants WHERE (slug=${value} OR id=${value}) AND active=true`
    : await sql`SELECT id,slug FROM tenants WHERE domain=${value} AND active=true`;
   return rows.length?{id:String(rows[0].id),slug:String(rows[0].slug)}:null;
  };
  let tenant:Tenant;
  if(tenantRef){
   const found=await findTenant('ref',tenantRef);
   if(!found)return fail(404,'Unknown tenant');
   tenant=found;
  }else{
   const host=normalizeHost(req.headers.host);
   const own=host?await findTenant('host',host):null;
   if(!own&&host&&!isSharedHost(host))return fail(404,'Unknown tenant');
   tenant=own??{id:DEFAULT_TENANT_ID,slug:DEFAULT_TENANT_SLUG};
  }
  res.setHeader('X-Tenant',tenant.slug);
  return await runWithTenant(tenant,async()=>{
  // Admin auth runs inside the tenant scope: readCredential() is now tenant-scoped (per-tenant admin),
  // so it needs the tenant in context. authenticated is reused below for the rate-limit fingerprint.
  const cookieName=adminCookieName(tenant);
  const token=adminAction||action==='session'||action.startsWith('kitchen-')?req.cookies?.[cookieName]:undefined;
  const credential=token&&secret.length>=32 ? await readCredential() : undefined;
  const authenticated=!!token&&secret.length>=32&&valid(token,signingKey(secret,credential));
  if(action==='session'&&req.method==='GET')return res.status(200).json({authenticated});
  if(adminAction&&!authenticated)return fail(401,'Authentication required');
  // Reject a wrong Content-Type on mutating requests early (lenient: only when a type is present).
  const contentType=String(req.headers['content-type']||'');
  if(['POST','PUT','PATCH','DELETE'].includes(req.method??'')&&req.body&&Object.keys(req.body).length>0&&contentType&&!/^application\/(json|x-www-form-urlencoded)/i.test(contentType))return res.status(415).json(errorBody('/request/unsupported-media-type','Content-Type must be application/json'));
  // Per-policy fixed windows (recordHit). Admin traffic is keyed by session + IP, public by IP;
  // each named policy carries its own limit + window so routes pick a tier instead of an ad-hoc bucket.
  const clientIp=visitorOf(String(req.headers['x-real-ip']||'unknown'));
  const rateFingerprint=authenticated&&token?('u:'+createHash('sha256').update(token).digest('hex').slice(0,16)+':ip:'+clientIp):('ip:'+clientIp);
  const limit=async(policy:RateLimitPolicyName,scope='',owner=tenant.id)=>{
   const {limit:max,message,windowSeconds}=RATE_LIMIT_POLICIES[policy];
   // Password attempts count per IP: signing in again must not hand out a fresh quota.
   const who=policy==='changePassword'?'ip:'+clientIp:rateFingerprint;
   const key=createHash('sha256').update([owner,policy,scope,who].join(':')).digest('hex');
   const {hits,retryAfter}=await recordHit(key,windowSeconds);
   const remaining=Math.max(0,max-hits);
   res.setHeader('RateLimit-Limit',String(max));
   res.setHeader('RateLimit-Remaining',String(remaining));
   res.setHeader('RateLimit-Reset',String(retryAfter));
   res.setHeader('X-RateLimit-Limit',String(max));
   res.setHeader('X-RateLimit-Remaining',String(remaining));
   if(hits<=max)return true;
   res.setHeader('Retry-After',String(retryAfter));
   res.status(429).json(errorBody('/request/rate-limit',message,{retryAfterSeconds:retryAfter}));
   return false;
  };
  if(adminAction&&action!=='admin-password'){
   const write=['POST','PUT','PATCH','DELETE'].includes(req.method??'');
   if(write&&!await limit('adminWrite'))return;
   if(!write&&action==='admin-report'&&!await limit('adminReport'))return;
  }
  if(req.method==='POST'&&['reservations','contact'].includes(action)&&!await limit('publicForm',action))return;
  // Cross-tenant operator endpoints. They write explicit tenant ids, so the resolved tenant is irrelevant —
  // also for their quota, or naming another shop in the URL would buy extra login attempts.
  if(await superadmin(req,res,{provisionSecret:config.PROVISION_SECRET||'',sessionSecret:secret,bootstrap:password,limit:(policy,scope)=>limit(policy,scope,'platform')}))return;
  if(await feature(req,res))return;
  if(await kitchen(req,res,{secret,admin:authenticated,limit}))return;
  if(await ordering(req,res,{limit}))return;
  if(action==='admin-push'&&await push(req,res,tenantId()))return;
  if(action==='login'&&req.method==='POST'){
   if(!await limit('login'))return;
   if(!adminConfigured(password,secret))return fail(503,'Admin not configured');
   const current=await readCredential();
   if(!equal(String(req.body?.username||''),'admin')||typeof req.body?.password!=='string'||!await matchesPassword(req.body.password,password,current))return fail(401,'Invalid credentials');
   const seconds=req.body.remember===true?REMEMBER_SECONDS:SESSION_SECONDS;
   res.setHeader('Set-Cookie',sessionCookie(cookieName,session(signingKey(secret,current),Date.now(),seconds),seconds));return res.json({authenticated:true});
  }
  if(action==='admin-password'){
   if(req.method!=='POST')return fail(405,'Method not allowed');
   if(!adminConfigured(password,secret))return fail(503,'Admin not configured');
   if(!await limit('changePassword'))return;
   const input=z.object({currentPassword:z.string().min(1),newPassword:z.string().min(6).max(256)}).strict().safeParse(req.body);
   if(!input.success||!input.data.newPassword.trim())return fail(400,'Invalid new password');
   const {currentPassword,newPassword}=input.data;
   if(!await matchesPassword(currentPassword,password,credential))return fail(403,'Invalid current password');
   if(equal(currentPassword,newPassword))return fail(400,'Password unchanged');
   if(!await replacePassword(newPassword,password,credential))return fail(409,'Credentials changed');
   res.setHeader('Set-Cookie',sessionCookie(cookieName,''));
   return res.json({ok:true});
  }
  if(action==='logout'&&req.method==='POST'){res.setHeader('Set-Cookie',sessionCookie(cookieName,''));return res.json({ok:true})}
  if(action==='image'&&req.method==='GET'){
   // Ids are unique across shops and an <img> cannot name its shop, so the photo is found by id alone.
   const id=rowId.safeParse(req.query.id);if(!id.success)return fail(400,'Invalid image ID');
   const rows=await sql`SELECT image FROM menu_items WHERE id=${id.data}`;
   const match=/^data:image\/(webp|png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/.exec(String(rows[0]?.image||''));
   if(!match)return fail(404,'Image unavailable');
   res.setHeader('Content-Type','image/'+match[1]);res.setHeader('X-Content-Type-Options','nosniff');res.end(Buffer.from(match[2],'base64'));return;
  }
  if(action==='menu'&&req.method==='GET'){
   const open=await openCategoryNames(),groups=await itemGroups();
   const rows=await sql`SELECT m.* FROM menu_items m JOIN menu_categories c ON c.tenant_id=m.tenant_id AND c.name=m.category WHERE m.hidden=false AND m.tenant_id=${tenantId()} ORDER BY c.position,c.name,m.position,m.id`;
   return sendCacheable((rows as any[]).filter(x=>open.has(x.category)).map(x=>{
    const optionGroups=groups.get(x.id)??[];
    return {id:x.id,name:x.name,category:x.category,description:x.description,image:x.image.startsWith('data:')?'/api/index?action=image&id='+encodeURIComponent(x.id):x.image,price:Number(x.price_cents)/100,sale:x.sale_cents===null?null:Number(x.sale_cents)/100,optionGroups,spice:Number(x.spice)||0,i18n:x.i18n??null,...(x.allergens?{allergens:x.allergens}:{}),...(x.marks.length?{marks:x.marks}:{}),...(inStock(x)&&choosable(optionGroups)?{}:{soldOut:true,...(!inStock(x)&&x.back_at?{backAt:x.back_at}:{})})};
   }));
  }
  if(action==='restaurant'&&req.method==='GET')return sendCacheable(publicShop(await readShop()));
  if(action==='manifest'&&req.method==='GET')return sendCacheable(manifest(await readShop(),req.query.app,req.query.tenant?'?tenant='+tenant.slug:''));
  if(action==='admin-metrics'&&req.method==='GET')return res.json(options.metrics?.()??{});
  if(action==='admin-summary'&&req.method==='GET'){
   const parsed=z.iso.date().safeParse(req.query.date);if(!parsed.success)return fail(400,'Invalid date');
   const {start,end}=berlinDayRangeUtc(parsed.data);
   const rows=await sql`SELECT created_at,status,total_cents FROM orders WHERE created_at>=${start} AND created_at<${end} AND tenant_id=${tenantId()}`;
   const map=new Map<string,{hour:number;status:string;count:number;total_cents:number}>();
   for(const o of rows as any[]){const hour=berlinHour(new Date(o.created_at));const k=hour+'|'+o.status;const cur=map.get(k)||{hour,status:o.status,count:0,total_cents:0};cur.count++;cur.total_cents+=Number(o.total_cents);map.set(k,cur);}
   return res.json([...map.values()].sort((a,b)=>a.hour-b.hour||a.status.localeCompare(b.status)));
  }
  if(action==='admin-menu'){
   if(req.method==='PATCH'){
    const parsed=availabilityInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid availability');
    const {id,available,until,kind}=parsed.data;
    if(until&&until<=berlinDate(new Date()))return fail(400,'Invalid return date');
    const back=!available&&until?berlinDayRangeUtc(until).start:null;
    const exists=kind==='option'
     ?await sql`SELECT 1 FROM options o JOIN option_groups g ON g.id=o.group_id WHERE o.id=${id} AND g.tenant_id=${tenantId()}`
     :await sql`SELECT 1 FROM menu_items WHERE id=${id} AND tenant_id=${tenantId()}`;
    if(!exists.length)return res.status(404).json({ok:false});
    if(kind==='option')await sql`UPDATE options SET available=${available},back_at=${back} WHERE id=${id}`;
    else await sql`UPDATE menu_items SET available=${available},back_at=${back} WHERE id=${id} AND tenant_id=${tenantId()}`;
    return res.json({ok:true});
   }
   if(req.method==='DELETE'){
    const parsed=z.object({id:rowId}).strict().safeParse(req.body);if(!parsed.success)return fail(400,'Invalid menu item');
    const done=await deleteDish(parsed.data.id);return res.status(done?200:404).json({ok:done});
   }
   if(req.method==='GET'){const gi=await itemGroupIds();const rows=await sql`SELECT m.* FROM menu_items m LEFT JOIN menu_categories c ON c.tenant_id=m.tenant_id AND c.name=m.category WHERE m.tenant_id=${tenantId()} ORDER BY c.position,m.category,m.position,m.id`;return res.json((rows as any[]).map(r=>{const available=inStock(r);return {...r,available,back_at:available?null:r.back_at,optionGroupIds:gi.get(r.id)||[]};}));}
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=menuInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid menu item');
    const x=parsed.data;
    try{x.image=await normalizeImage(x.image)}catch{return fail(400,'Invalid image. Use PNG, JPEG or WebP up to 128 KB.')}
    const code=await transaction(async()=>{
    const cat=await sql`SELECT 1 FROM menu_categories WHERE name=${x.category} AND tenant_id=${tenantId()}`;
    if(req.method==='POST'){
     if(!cat.length)return 409;
     const r=await insertOnce`INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,available,hidden,spice,i18n,allergens,marks,position,tenant_id) VALUES(${x.id},${x.name},${x.category},${x.description},${x.image},${x.price_cents},${x.sale_cents},${x.available},${x.hidden??false},${x.spice},${x.i18n===null?null:JSON.stringify(x.i18n)},${x.allergens?JSON.stringify(x.allergens):null},${JSON.stringify(x.marks??[])},${await lastPlace(x.category)},${tenantId()})`;
     if(!r.affectedRows)return 409;
     await linkMedia('menu',x.id,x.image.startsWith('/api/')?[x.image.split('&id=')[1]]:[]);
     await setItemGroups(x.id,x.optionGroupIds);
     return 201;
    }
    if(!cat.length)return 404;
    const [stored]=await sql`SELECT hidden,category,position,allergens,marks FROM menu_items WHERE id=${x.id} AND tenant_id=${tenantId()}`;if(!stored)return 404;
    const allergens=x.allergens===undefined?stored.allergens:x.allergens;
    await sql`UPDATE menu_items SET name=${x.name},category=${x.category},description=${x.description},image=${x.image},price_cents=${x.price_cents},sale_cents=${x.sale_cents},hidden=${x.hidden??stored.hidden},spice=${x.spice},i18n=${x.i18n===null?null:JSON.stringify(x.i18n)},allergens=${allergens&&JSON.stringify(allergens)},marks=${JSON.stringify(x.marks??stored.marks)},position=${stored.category===x.category?stored.position:await lastPlace(x.category)} WHERE id=${x.id} AND tenant_id=${tenantId()}`;
    await linkMedia('menu',x.id,x.image.startsWith('/api/')?[x.image.split('&id=')[1]]:[]);
    await setItemGroups(x.id,x.optionGroupIds);
    return 200;
    });
    return res.status(code).json({ok:code<300});
   }
  }
  if(action==='admin-allergens'&&req.method==='PUT'){
   const parsed=allergensInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid allergens');
   return await saveAllergens(parsed.data)?res.json({ok:true}):fail(404,'Unknown dish');
  }
  if(action==='admin-menu-order'&&req.method==='PUT'){
   const parsed=menuOrderInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid order');
   return await saveMenuOrder(parsed.data)?res.json({ok:true}):fail(409,'Menu changed');
  }
  if(action==='admin-categories'){
   if(req.method==='GET')return res.json(await sql`SELECT name,hidden,schedule_enabled AS "scheduleEnabled",days,from_time AS "fromTime",to_time AS "toTime" FROM menu_categories WHERE tenant_id=${tenantId()} ORDER BY position,name`);
   if(req.method==='POST'){const parsed=categoryInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid category');const r=await insertOnce`INSERT INTO menu_categories(name,position,tenant_id) VALUES(${parsed.data.name},(SELECT COALESCE(MAX(position),0)+1 FROM menu_categories WHERE tenant_id=${tenantId()}),${tenantId()})`;return res.status(r.affectedRows?201:409).json({ok:!!r.affectedRows})}
   if(req.method==='PATCH'){const parsed=categoryUpdateInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid category');const x=parsed.data;const exists=await sql`SELECT 1 FROM menu_categories WHERE name=${x.name} AND tenant_id=${tenantId()}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE menu_categories SET hidden=${x.hidden},schedule_enabled=${x.scheduleEnabled},days=${JSON.stringify(x.days)},from_time=${x.fromTime},to_time=${x.toTime} WHERE name=${x.name} AND tenant_id=${tenantId()}`;return res.status(200).json({ok:true})}
   if(req.method==='PUT'){
    const parsed=categoryRenameInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid category');
    const result=await renameCategory(parsed.data.name,parsed.data.newName);
    return res.status(result==='ok'?200:result==='missing'?404:409).json({ok:result==='ok'});
   }
   if(req.method==='DELETE'){
    const parsed=categoryInput.strict().safeParse(req.body);if(!parsed.success)return fail(400,'Invalid category');
    const result=await deleteCategory(parsed.data.name);
    return res.status(result==='ok'?200:result==='missing'?404:409).json({ok:result==='ok'});
   }
  }
  if(action==='admin-option-groups'){
   if(req.method==='GET')return res.json([...(await loadOptionGroups()).values()]);
   if(req.method==='DELETE'){
    const parsed=z.object({id:rowId}).strict().safeParse(req.body);if(!parsed.success)return fail(400,'Invalid group');
    const gid=parsed.data.id;
    const code=await transaction(async()=>{
     const owned=await sql`SELECT 1 FROM option_groups WHERE id=${gid} AND tenant_id=${tenantId()}`;if(!owned.length)return 404;
     await sql`DELETE FROM options WHERE group_id=${gid}`;await sql`DELETE FROM item_option_groups WHERE group_id=${gid}`;await sql`DELETE FROM option_groups WHERE id=${gid} AND tenant_id=${tenantId()}`;
     return 200;
    });
    return res.status(code).json({ok:code<300});
   }
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=optionGroupInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid option group');
    const g=parsed.data;
    // One transaction: options are replaced as a set, and an id already in use must not leave the group empty.
    const code=await transaction(async()=>{
     if(req.method==='POST'){const r=await insertOnce`INSERT INTO option_groups(id,name,min_select,max_select,tenant_id) VALUES(${g.id},${g.name},${g.minSelect},${g.maxSelect},${tenantId()})`;if(!r.affectedRows)return 409;}
     else{const exists=await sql`SELECT 1 FROM option_groups WHERE id=${g.id} AND tenant_id=${tenantId()}`;if(!exists.length)return 404;await sql`UPDATE option_groups SET name=${g.name},min_select=${g.minSelect},max_select=${g.maxSelect} WHERE id=${g.id} AND tenant_id=${tenantId()}`;}
     const sold=new Map((await sql`SELECT id,available,back_at FROM options WHERE group_id=${g.id}`).map((o:any)=>[o.id,o]));
     await sql`DELETE FROM options WHERE group_id=${g.id}`;
     for(const [position,o] of g.options.entries()){
      const kept=sold.get(o.id) as {available:boolean;back_at:Date|null}|undefined;
      await sql`INSERT INTO options(id,group_id,name,price_cents,position,available,back_at) VALUES(${o.id},${g.id},${o.name},${o.price_cents},${position},${kept?.available??true},${kept?.back_at??null})`;
     }
     return req.method==='POST'?201:200;
    }).catch(error=>{if((error as {code?:string}).code==='23505')return 409;throw error;});
    return res.status(code).json({ok:code<300});
   }
  }
  if(action==='admin-settings'){
   if(req.method==='GET'){const {preparationMinutes,...shop}=await readShop();return res.json({...shop,preparation_minutes:preparationMinutes,state:publicShop({preparationMinutes,...shop})});}
   if(req.method==='PUT'){
    const parsed=restaurantInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid restaurant settings');
    const x=parsed.data,kept=await readShop();
    await transaction(async()=>{
     const logo=x.logo??kept.logo;
     if(logo!==kept.logo)await linkMedia('logo','logo',logo.startsWith('/api/')?[logo.split('&id=')[1]]:[]);
     await sql`UPDATE restaurant_settings SET name=${x.name},address=${x.address},phone=${x.phone},preparation_minutes=${x.preparation_minutes},accepting=${x.accepting??kept.accepting},accept_schedule=${x.acceptSchedule===null?null:JSON.stringify(x.acceptSchedule)},holidays=${JSON.stringify(x.holidays??kept.holidays)},order_ahead=${x.orderAhead??kept.orderAhead},auto_accept=${x.autoAccept??kept.autoAccept},answer_minutes=${x.answerMinutes??kept.answerMinutes},logo=${logo},accent=${x.accent??kept.accent},table_orders=${x.tableOrders??kept.tableOrders},language=${x.language??kept.language} WHERE tenant_id=${tenantId()}`;
     // The operator's list of shops shows the same name.
     await sql`UPDATE tenants SET name=${x.name} WHERE id=${tenantId()}`;
    });
    return res.status(200).json({ok:true});
   }
   if(req.method==='PATCH'){
    // What an owner switches with one tap: the shop itself, orders at the table, and a pause that ends by itself.
    const parsed=settingsPatch.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid restaurant settings');
    const x=parsed.data;
    if('accepting' in x)await sql`UPDATE restaurant_settings SET accepting=${x.accepting} WHERE tenant_id=${tenantId()}`;
    else if('tableOrders' in x)await sql`UPDATE restaurant_settings SET table_orders=${x.tableOrders} WHERE tenant_id=${tenantId()}`;
    else{
     const now=new Date();
     const until=x.pause==='resume'?null:x.pause==='today'?berlinDayRangeUtc(berlinDate(now)).end:new Date(+now+x.pause*60000);
     await sql`UPDATE restaurant_settings SET paused_until=${until},pause_message=${until?x.message:''} WHERE tenant_id=${tenantId()}`;
    }
    return res.json(publicShop(await readShop()));
   }
  }
  if(action==='admin-promotions'){
   if(req.method==='GET')return res.json(await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",customer,once_per_customer AS "oncePerCustomer",exclusive,display,days,from_time AS "fromTime",to_time AS "toTime",coupon,active,used FROM promotions WHERE tenant_id=${tenantId()} ORDER BY created_at DESC`);
   if(req.method==='PATCH'){const parsed=z.object({id:rowId,active:z.boolean()}).strict().safeParse(req.body);if(!parsed.success)return fail(400,'Invalid toggle');const exists=await sql`SELECT 1 FROM promotions WHERE id=${parsed.data.id} AND tenant_id=${tenantId()}`;if(!exists.length)return res.status(404).json({ok:false});await sql`UPDATE promotions SET active=${parsed.data.active} WHERE id=${parsed.data.id} AND tenant_id=${tenantId()}`;return res.status(200).json({ok:true})}
   if(req.method==='DELETE'){const parsed=z.object({id:rowId}).strict().safeParse(req.body);if(!parsed.success)return fail(400,'Invalid promotion');const r=await sql`DELETE FROM promotions WHERE id=${parsed.data.id} AND tenant_id=${tenantId()}`;return res.status(r.affectedRows?200:404).json({ok:!!r.affectedRows})}
   if(req.method==='POST'||req.method==='PUT'){
    const parsed=promotionInput.safeParse(req.body);if(!parsed.success)return fail(400,'Invalid promotion');
    const x=parsed.data;
    if(req.method==='POST'){
     const r=await insertOnce`INSERT INTO promotions(id,name,description,type,percent,amount_cents,min_order_cents,order_mode,customer,once_per_customer,exclusive,display,days,from_time,to_time,coupon,active,tenant_id) VALUES(${x.id},${x.name},${x.description},${x.type},${x.percent},${x.amount_cents},${x.min_order_cents},${x.orderMode},${x.customer},${x.oncePerCustomer},${x.exclusive},${x.display},${JSON.stringify(x.days)},${x.fromTime},${x.toTime},${x.coupon},${x.active},${tenantId()})`;
     return res.status(r.affectedRows?201:409).json({ok:!!r.affectedRows});
    }
    const exists=await sql`SELECT 1 FROM promotions WHERE id=${x.id} AND tenant_id=${tenantId()}`;if(!exists.length)return res.status(404).json({ok:false});
    await sql`UPDATE promotions SET name=${x.name},description=${x.description},type=${x.type},percent=${x.percent},amount_cents=${x.amount_cents},min_order_cents=${x.min_order_cents},order_mode=${x.orderMode},customer=${x.customer},once_per_customer=${x.oncePerCustomer},exclusive=${x.exclusive},display=${x.display},days=${JSON.stringify(x.days)},from_time=${x.fromTime},to_time=${x.toTime},coupon=${x.coupon},active=${x.active} WHERE id=${x.id} AND tenant_id=${tenantId()}`;
    return res.status(200).json({ok:true});
   }
  }
  // The page takes these off the total it shows, so only what every guest gets on every order may be listed.
  if(action==='promotions'&&req.method==='GET'){
   return res.json(await sql`SELECT id,name,description,type,percent,amount_cents,min_order_cents,order_mode AS "orderMode",display,days,from_time AS "fromTime",to_time AS "toTime",active FROM promotions WHERE active=true AND customer='any' AND once_per_customer=false AND display IN ('always','limited') AND type IN ('cart_percent','cart_amount') AND order_mode IN ('any','pickup') AND tenant_id=${tenantId()}`);
  }
  return res.status(action.startsWith('admin')?401:404).json(errorBody(action.startsWith('admin')?'/request/unauthorized':'/request/not-found','Not available'));
  });
 }catch(error){if(error instanceof ApiError)return res.status(error.status).json(errorBody(typeForStatus(error.status),error.message));logRequestError({requestId:correlationId,action,status:503,errorName:error instanceof Error?error.name:'Unknown',message:error instanceof Error?error.message:undefined});return res.status(503).json(errorBody('/service/unavailable','Service unavailable',{correlationId}))}
}
}
export default createHandler();
