// Authoritative promotion/time calculation. The frontend is a separate repository
// and maintains its own display-only preview; no cross-repository imports.

export type PromotionType='cart_percent'|'item_percent'|'cart_amount'|'free_delivery'|'bogo'|'free_item';
export type DisplayMode='always'|'limited'|'coupon_only';
export type OrderMode='any'|'pickup'|'delivery';
export type Customer='any'|'new'|'returning';

export type Promotion={
 id:string;name:string;description:string;type:PromotionType;
 percent:number;amount_cents:number;min_order_cents:number;
 orderMode:OrderMode;customer:Customer;oncePerCustomer:boolean;exclusive:boolean;
 display:DisplayMode;days:number[];fromTime:string;toTime:string;coupon:string;
 active:boolean;used:number;
};

// Day index used throughout: 0 = Monday … 6 = Sunday.
const WEEKDAY:Record<string,number>={Mon:0,Tue:1,Wed:2,Thu:3,Fri:4,Sat:5,Sun:6};

/** Current weekday (Mon=0) and HH:MM in the Europe/Berlin timezone. */
export function berlinParts(date:Date=new Date()):{day:number;time:string}{
 const parts=new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',weekday:'short',hour:'2-digit',minute:'2-digit',hour12:false}).formatToParts(date);
 const get=(t:string)=>parts.find(p=>p.type===t)?.value??'';
 const day=WEEKDAY[get('weekday')]??0;
 let hour=get('hour');if(hour==='24')hour='00';
 return {day,time:`${hour}:${get('minute')}`};
}

/** Minutes east of UTC for Europe/Berlin at the given instant (handles CET/CEST). */
export function berlinOffsetMinutes(date:Date):number{
 const parts=new Intl.DateTimeFormat('en-US',{timeZone:'Europe/Berlin',hour12:false,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit'}).formatToParts(date).reduce((a:Record<string,string>,p)=>{a[p.type]=p.value;return a;},{});
 const h=parts.hour==='24'?'00':parts.hour;
 const asUTC=Date.UTC(+parts.year,+parts.month-1,+parts.day,+h,+parts.minute,+parts.second);
 return Math.round((asUTC-date.getTime())/60000);
}

/** The hour (0–23) of an instant in Europe/Berlin. */
export function berlinHour(date:Date):number{
 return +new Intl.DateTimeFormat('en-GB',{timeZone:'Europe/Berlin',hour:'2-digit',hour12:false}).format(date).slice(0,2)%24;
}

/** UTC [start,end) instants covering the given YYYY-MM-DD calendar day in Europe/Berlin. */
export function berlinDayRangeUtc(dateStr:string):{start:Date;end:Date}{
 const midnight=(ds:string)=>{
  const [y,m,d]=ds.split('-').map(Number);
  const base=Date.UTC(y,m-1,d,0,0,0);
  return new Date(base-berlinOffsetMinutes(new Date(base))*60000);
 };
 const start=midnight(dateStr);
 const nx=new Date(Date.UTC(+dateStr.slice(0,4),+dateStr.slice(5,7)-1,+dateStr.slice(8,10)+1));
 const nextStr=`${nx.getUTCFullYear()}-${String(nx.getUTCMonth()+1).padStart(2,'0')}-${String(nx.getUTCDate()).padStart(2,'0')}`;
 return {start,end:midnight(nextStr)};
}

export type MenuCategory={name:string;hidden:boolean;scheduleEnabled:boolean;days:number[];fromTime:string;toTime:string};

export type AcceptWindow=[string,string];
/** F09: whether the restaurant is accepting orders now — master toggle, then per-weekday windows (Europe/Berlin). null/empty schedule = always on. */
export function isAcceptingNow(s:{accepting:boolean;acceptSchedule:AcceptWindow[][]|null},now:{day:number;time:string}):boolean{
 if(!s.accepting)return false;
 const sched=s.acceptSchedule;
 if(!sched||!sched.length)return true;
 const windows=sched[now.day]||[];
 return windows.some(([from,to])=>now.time>=from&&now.time<to);
}

/** F02+F03: a category is orderable now unless it is hidden, or scheduled and outside its weekday/time window (Europe/Berlin). */
export function isCategoryOpen(cat:Pick<MenuCategory,'hidden'|'scheduleEnabled'|'days'|'fromTime'|'toTime'>,now:{day:number;time:string}):boolean{
 if(cat.hidden)return false;
 if(!cat.scheduleEnabled)return true;
 return cat.days.includes(now.day)&&now.time>=cat.fromTime&&now.time<cat.toTime;
}

/** True when a "limited" promotion is live for the given weekday/time; non-limited promos are always in-window. */
export function isWithinWindow(promo:Pick<Promotion,'display'|'days'|'fromTime'|'toTime'>,now:{day:number;time:string}):boolean{
 if(promo.display!=='limited')return true;
 return promo.days.includes(now.day)&&now.time>=promo.fromTime&&now.time<promo.toTime;
}

export type ApplyContext={day:number;time:string;subtotalCents:number;orderMode:'pickup'|'delivery'|'table'};

function discountFor(promo:Promotion,subtotalCents:number):number{
 let raw=0;
 if(promo.type==='cart_percent')raw=Math.floor(subtotalCents*promo.percent/100);
 else if(promo.type==='cart_amount')raw=promo.amount_cents;
 if(raw<=0)return 0;
 // Keep the order total strictly positive (orders.total_cents CHECK(>0)).
 return Math.min(raw,Math.max(subtotalCents-1,0));
}

/** True when a cart promo applies to this cart/time (ignores customer identity and how it is redeemed). */
function applies(promo:Promotion,ctx:ApplyContext):boolean{
 if(!promo.active)return false;
 if(promo.type!=='cart_percent'&&promo.type!=='cart_amount')return false;
 if(promo.orderMode!=='any'&&promo.orderMode!==ctx.orderMode)return false;
 if(ctx.subtotalCents<promo.min_order_cents)return false;
 if(!isWithinWindow(promo,ctx))return false;
 return discountFor(promo,ctx.subtotalCents)>0;
}

/** True when an auto-applied cart promo is eligible for this cart/time (ignores customer identity). */
export function isEligible(promo:Promotion,ctx:ApplyContext):boolean{
 return promo.display!=='coupon_only'&&applies(promo,ctx);
}

/**
 * The best promotion behind a coupon code. `minimum` names the order value still missing, so the guest
 * learns what to do; every other failure is just "not valid" and does not reveal whether a code exists.
 */
export function redeemCoupon(promos:Promotion[],code:string,ctx:ApplyContext):{promo:Promotion;discountCents:number}|{error:'invalid'}|{error:'minimum';minOrderCents:number}{
 const wanted=code.trim().toUpperCase();
 const matching=wanted?promos.filter(p=>p.coupon.trim().toUpperCase()===wanted):[];
 let best:{promo:Promotion;discountCents:number}|null=null;
 for(const promo of matching){
  if(!applies(promo,ctx))continue;
  const discountCents=discountFor(promo,ctx.subtotalCents);
  if(!best||discountCents>best.discountCents)best={promo,discountCents};
 }
 if(best)return best;
 const short=matching.find(p=>applies(p,{...ctx,subtotalCents:Math.max(ctx.subtotalCents,p.min_order_cents)}));
 return short?{error:'minimum',minOrderCents:short.min_order_cents}:{error:'invalid'};
}

/**
 * Pick the single best auto-applied cart promotion for the cart.
 * The caller is responsible for customer-type / once-per-customer filtering.
 */
export function pickAutoPromotion(promos:Promotion[],ctx:ApplyContext):{promo:Promotion;discountCents:number}|null{
 let best:{promo:Promotion;discountCents:number}|null=null;
 for(const promo of promos){
  if(!isEligible(promo,ctx))continue;
  const discountCents=discountFor(promo,ctx.subtotalCents);
  if(!best||discountCents>best.discountCents)best={promo,discountCents};
 }
 return best;
}
