import {z} from 'zod';
import {rowId,zip} from './contracts.js';
const categoryName=z.string().trim().min(1).max(80).refine(x=>!['Ưu đãi','Tất cả'].includes(x),'Reserved category name');
export const categoryInput=z.object({name:categoryName});
export const categoryRenameInput=z.object({name:categoryName,newName:categoryName}).strict();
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
// What a shop states about a dish itself. Allergens follow annex II of EU regulation 1169/2011, cereals and nuts by name;
// additives are the ones a German menu has to name (§ 5 LMZDV, § 5 AromenDV), and caffeine.
export const allergenCodes=['wheat','spelt','rye','barley','oats','crustaceans','eggs','fish','peanuts','soy','milk','almonds','hazelnuts','walnuts','cashews','pecans','brazil','pistachios','macadamia','celery','mustard','sesame','sulphites','lupin','molluscs'] as const;
export const additiveCodes=['colour','preservative','nitrite','nitrate','antioxidant','enhancer','phosphate','sweetener','phenylalanine','laxative','blackened','waxed','quinine','caffeine'] as const;
export const markCodes=['vegetarian','vegan','halal'] as const;
// null: the shop has not said anything yet. An empty list: it says there is nothing to declare.
const stated=z.array(z.enum([...allergenCodes,...additiveCodes])).max(60).nullable();
export const allergensInput=z.object({ids:z.array(rowId).min(1).max(1000),allergens:stated}).strict();
export type AllergensInput=z.infer<typeof allergensInput>;
export const menuInput=z.object({id:rowId,name:z.string().trim().min(2).max(160),category:categoryName,description:z.string().max(1000),image:z.union([z.literal(''),z.string().regex(/^\/api\/index\?action=media&id=[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/),z.string().regex(/^\/restaurant\/(?:[\w-]+\/)*[\w.-]+\.(?:png|webp|jpg)$/),z.string().max(175000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/),z.url({protocol:/^https$/})]),price_cents:z.number().int().min(1).max(1000000),sale_cents:z.number().int().min(1).nullable(),available:z.boolean(),hidden:z.boolean().optional(),spice:z.number().int().min(0).max(3).default(0),optionGroupIds:z.array(rowId).max(20).default([]),i18n:menuI18n.nullable().default(null),allergens:stated.optional(),marks:z.array(z.enum(markCodes)).max(3).optional()}).refine(x=>x.sale_cents===null||x.sale_cents<=x.price_cents,'Discount exceeds price');
export const optionGroupInput=z.object({
 id:rowId,
 name:z.string().trim().min(1).max(120),
 minSelect:z.number().int().min(0).max(20),
 maxSelect:z.number().int().min(0).max(20),
 options:z.array(z.object({id:rowId,name:z.string().trim().min(1).max(120),price_cents:z.number().int().min(0).max(100000)})).min(1).max(30),
}).refine(x=>x.maxSelect===0||x.maxSelect>=x.minSelect,'maxSelect below minSelect')
  .refine(x=>x.minSelect<=x.options.length,'minSelect exceeds option count');
const acceptWindow=z.tuple([categoryTime,categoryTime]).refine(([a,b])=>a<b,'End after start');
const acceptSchedule=z.array(z.array(acceptWindow).max(4)).length(7).nullable();
const holiday=z.object({from:z.iso.date(),to:z.iso.date(),note:z.string().trim().max(120).default('')}).refine(x=>x.from<=x.to,'End before start');
const cents=z.number().int().min(0).max(100000);
const deliveryArea=z.object({zip,place:z.string().trim().min(2).max(60).regex(/^[^\n]*$/),feeCents:cents,minOrderCents:cents,freeFromCents:cents.min(1).nullable(),minutes:z.number().int().min(5).max(120)}).strict();
// Fields added later are optional: a page that does not know them must not reset them.
export const restaurantInput=z.object({name:z.string().trim().min(2).max(120),address:z.string().trim().min(3).max(300),phone:z.string().max(40),preparation_minutes:z.number().int().min(5).max(180),acceptSchedule:acceptSchedule.default(null),
 accepting:z.boolean().optional(),
 holidays:z.array(holiday).max(40).optional(),
 orderAhead:z.number().int().min(0).max(14).optional(),
 autoAccept:z.boolean().optional(),
 answerMinutes:z.number().int().min(0).max(120).optional(),
 logo:z.union([z.literal(''),z.string().regex(/^\/api\/index\?action=media&id=[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/)]).optional(),
 accent:z.string().regex(/^(#[\da-f]{6})?$/i).optional(),
 tableOrders:z.boolean().optional(),
 language:z.enum(['de','vi','en']).optional(),
 delivery:z.boolean().optional(),
 deliveryAreas:z.array(deliveryArea).max(40).refine(x=>new Set(x.map(a=>a.zip)).size===x.length,'Postcode twice').optional(),
});
export const settingsPatch=z.union([
 z.object({accepting:z.boolean()}).strict(),
 z.object({tableOrders:z.boolean()}).strict(),
 z.object({delivery:z.boolean()}).strict(),
 z.object({pause:z.union([z.literal('resume'),z.literal('today'),z.number().int().min(5).max(1440)]),message:z.string().trim().max(200).default('')}).strict(),
]);

// The menu as the owner arranged it: all categories, or all dishes of one category.
export const menuOrderInput=z.union([
 z.object({categories:z.array(categoryName).min(1).max(300)}).strict(),
 z.object({category:categoryName,items:z.array(rowId).min(1).max(1000)}).strict(),
]);
export type MenuOrder=z.infer<typeof menuOrderInput>;

// `until` is the first day (YYYY-MM-DD, Berlin) the dish or option is back; without it, until switched on again.
export const availabilityInput=z.object({id:rowId,available:z.boolean(),until:z.iso.date().nullable().optional(),kind:z.enum(['item','option']).default('item')}).strict();

const timeString=z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/,'Time must be HH:MM');
const amount=z.number().int().min(0).max(1000000);
export const promotionInput=z.object({
 id:rowId,
 name:z.string().trim().min(2).max(60),
 description:z.string().max(200).default(''),
 type:z.enum(['cart_percent','cart_amount','item_percent','bogo','free_item']),
 percent:z.number().int().min(0).max(100),
 amount_cents:amount,
 min_order_cents:amount,
 dishes:z.array(rowId).max(1000).default([]),
 categories:z.array(categoryName).max(100).default([]),
 orderMode:z.enum(['any','pickup','delivery']),
 customer:z.enum(['any','new','returning']),
 oncePerCustomer:z.boolean(),
 display:z.enum(['always','limited']),
 days:z.array(z.number().int().min(0).max(6)).max(7),
 fromTime:timeString,
 toTime:timeString,
 startsOn:z.iso.date().nullable().default(null),
 endsOn:z.iso.date().nullable().default(null),
 maxUses:z.number().int().min(1).max(1000000).nullable().default(null),
 coupon:z.string().trim().max(40).toUpperCase(),
 active:z.boolean(),
}).refine(x=>!['cart_percent','item_percent','bogo'].includes(x.type)||x.percent>=1,{path:['percent'],message:'Percent must be 1–100'})
  .refine(x=>x.type!=='cart_amount'||x.amount_cents>=1,{path:['amount_cents'],message:'Discount amount required'})
  .refine(x=>x.type.startsWith('cart_')||x.dishes.length+x.categories.length>0,{path:['dishes'],message:'Dishes required'})
  // The guest picks the free dish in the basket, so the list has to be short, and it comes on top of an order.
  .refine(x=>x.type!=='free_item'||x.dishes.length<=10&&!x.categories.length,{path:['dishes'],message:'Up to ten free dishes'})
  .refine(x=>x.type!=='free_item'||x.min_order_cents>=1,{path:['min_order_cents'],message:'Order value required'})
  .refine(x=>x.display!=='limited'||x.days.length>=1,{path:['days'],message:'Select at least one day'})
  .refine(x=>x.display!=='limited'||x.fromTime<x.toTime,{path:['toTime'],message:'End time must be after start time'})
  .refine(x=>!x.startsOn||!x.endsOn||x.startsOn<=x.endsOn,{path:['endsOn'],message:'End before start'});
export type PromotionInput=z.infer<typeof promotionInput>;
