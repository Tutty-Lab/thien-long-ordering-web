import {z} from 'zod';
const categoryName=z.string().trim().min(1).max(80).refine(x=>!['Ưu đãi','Tất cả'].includes(x),'Reserved category name');
export const categoryInput=z.object({name:categoryName});
const categoryTime=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/,'Time must be HH:MM');
export const categoryUpdateInput=z.object({
 name:categoryName,
 hidden:z.boolean(),
 scheduleEnabled:z.boolean(),
 days:z.array(z.number().int().min(0).max(6)).max(7),
 fromTime:categoryTime,
 toTime:categoryTime,
}).refine(x=>!x.scheduleEnabled||x.days.length>=1,'Select at least one day')
  .refine(x=>!x.scheduleEnabled||x.fromTime<x.toTime,'End time must be after start time');
const langText=z.object({de:z.string().max(1000).optional(),en:z.string().max(1000).optional(),vi:z.string().max(1000).optional()});
const menuI18n=z.object({name:langText.optional(),description:langText.optional()});
export const menuInput=z.object({id:z.string().min(1).max(60),name:z.string().trim().min(2).max(160),category:categoryName,description:z.string().max(1000),image:z.union([z.literal(''),z.string().regex(/^\/api\/index\?action=media&id=[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/),z.string().regex(/^\/restaurant\/[\w.-]+\.(?:png|webp|jpg)$/),z.string().max(175000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),z.url().refine(x=>new URL(x).protocol==='https:','HTTPS required')]),price_cents:z.number().int().min(1).max(1000000),sale_cents:z.number().int().min(1).nullable(),available:z.boolean(),optionGroupIds:z.array(z.string().min(1).max(60)).max(20).default([]),i18n:menuI18n.nullable().default(null)}).refine(x=>x.sale_cents===null||x.sale_cents<=x.price_cents,'Discount exceeds price');
export const optionGroupInput=z.object({
 id:z.string().min(1).max(60),
 name:z.string().trim().min(1).max(120),
 minSelect:z.number().int().min(0).max(20),
 maxSelect:z.number().int().min(0).max(20),
 options:z.array(z.object({id:z.string().min(1).max(60),name:z.string().trim().min(1).max(120),price_cents:z.number().int().min(0).max(100000)})).min(1).max(30),
}).refine(x=>x.maxSelect===0||x.maxSelect>=x.minSelect,'maxSelect below minSelect')
  .refine(x=>x.minSelect<=x.options.length,'minSelect exceeds option count');
const acceptWindow=z.tuple([categoryTime,categoryTime]).refine(([a,b])=>a<b,'End after start');
const acceptSchedule=z.array(z.array(acceptWindow).max(4)).length(7).nullable();
export const restaurantInput=z.object({name:z.string().trim().min(2).max(120),address:z.string().trim().min(3).max(300),phone:z.string().max(40),preparation_minutes:z.number().int().min(5).max(180),accepting:z.boolean().default(true),acceptSchedule:acceptSchedule.default(null)});

export const availabilityInput=z.object({id:z.string().min(1).max(60),available:z.boolean()}).strict();

const timeString=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/,'Time must be HH:MM');
export const promotionInput=z.object({
 id:z.string().min(1).max(60),
 name:z.string().trim().min(2).max(60),
 description:z.string().max(200).default(''),
 type:z.enum(['cart_percent','item_percent','cart_amount','free_delivery','bogo','free_item']),
 percent:z.number().int().min(0).max(100),
 amount_cents:z.number().int().min(0).max(1000000),
 min_order_cents:z.number().int().min(0).max(1000000),
 orderMode:z.enum(['any','pickup','delivery']),
 customer:z.enum(['any','new','returning']),
 oncePerCustomer:z.boolean(),
 exclusive:z.boolean(),
 display:z.enum(['always','limited','coupon_only']),
 days:z.array(z.number().int().min(0).max(6)).max(7),
 fromTime:timeString,
 toTime:timeString,
 coupon:z.string().trim().max(40),
 active:z.boolean(),
}).refine(x=>!(x.type==='cart_percent'||x.type==='item_percent')||(x.percent>=1&&x.percent<=100),'Percent must be 1–100')
  .refine(x=>x.type!=='cart_amount'||x.amount_cents>=1,'Discount amount required')
  .refine(x=>x.display!=='limited'||x.days.length>=1,'Select at least one day')
  .refine(x=>x.display!=='limited'||x.fromTime<x.toTime,'End time must be after start time')
  .refine(x=>x.display!=='coupon_only'||x.coupon.length>=1,'Coupon code required');
