import {test} from 'node:test';
import assert from 'node:assert/strict';
import {berlinParts,isWithinWindow,pickAutoPromotion,worthOf,type Basket,type BasketLine,type Promotion} from '../server/promotions.js';
import {promotionInput} from '../server/admin-contracts.js';

const base:Promotion={id:'p',name:'Giảm trưa',description:'',type:'cart_percent',percent:15,amount_cents:0,min_order_cents:1500,dishes:[],categories:[],orderMode:'any',customer:'any',oncePerCustomer:false,display:'limited',days:[0,1,2,3,4],fromTime:'10:00',toTime:'15:00',startsOn:null,endsOn:null,coupon:''};
const line=(id:string,unitCents:number,quantity=1,extra:Partial<BasketLine>={}):BasketLine=>({id,category:'Pizza',quantity,unitCents,dishCents:unitCents,...extra});
const noon:Basket={day:0,date:'2026-12-28',time:'12:00',orderMode:'pickup',lines:[line('a',2000)]};

test('berlinParts gives the day, the date and the time in Berlin',()=>{
 assert.deepEqual(berlinParts(new Date('2026-11-27T12:30:00Z')),{day:4,date:'2026-11-27',time:'13:30'});
 assert.deepEqual(berlinParts(new Date('2026-12-31T23:05:00Z')),{day:4,date:'2027-01-01',time:'00:05'});
});

test('isWithinWindow respects day and half-open time range',()=>{
 assert.equal(isWithinWindow(base,{day:0,time:'12:00'}),true);
 assert.equal(isWithinWindow(base,{day:0,time:'10:00'}),true);   // inclusive start
 assert.equal(isWithinWindow(base,{day:0,time:'15:00'}),false);  // exclusive end
 assert.equal(isWithinWindow(base,{day:0,time:'09:59'}),false);
 assert.equal(isWithinWindow(base,{day:5,time:'12:00'}),false);  // Saturday not selected
 assert.equal(isWithinWindow({...base,display:'always'},{day:5,time:'03:00'}),true);
});

test('pickAutoPromotion applies the lunch discount only inside its window and over the minimum',()=>{
 assert.equal(pickAutoPromotion([base],noon)?.discountCents,300);                                // 15% of 2000
 assert.equal(pickAutoPromotion([base],{...noon,lines:[line('a',1000)]}),null);                  // below minimum
 assert.equal(pickAutoPromotion([base],{...noon,time:'16:00'}),null);                            // outside window
 assert.equal(pickAutoPromotion([{...base,orderMode:'delivery'}],noon),null);
 assert.equal(pickAutoPromotion([{...base,coupon:'TRUA15'}],noon),null);                         // needs its code
 for(const [startsOn,endsOn,on] of [['2026-12-28','2026-12-28',true],['2026-12-29',null,false],[null,'2026-12-27',false]] as const)
  assert.equal(!!pickAutoPromotion([{...base,startsOn,endsOn}],noon),on);
});

test('pickAutoPromotion picks the largest discount and keeps the total positive',()=>{
 const twenty={...base,id:'tw',percent:20};
 assert.equal(pickAutoPromotion([{...base,percent:10},twenty],noon)?.promo.id,'tw');
 const huge={...base,id:'amt',type:'cart_amount'as const,percent:0,amount_cents:999999};
 assert.equal(pickAutoPromotion([huge],noon)?.discountCents,1999);
});

test('a percentage off some dishes counts their extras and leaves the rest alone',()=>{
 const promo={...base,type:'item_percent'as const,percent:20,min_order_cents:0,dishes:['a'],categories:['Tee']};
 const worth=(lines:BasketLine[])=>worthOf(promo,{...noon,lines});
 assert.deepEqual(worth([line('a',1250,2,{dishCents:1000}),line('b',900),line('c',350,1,{category:'Tee'})]),{lacks:null,cents:570});
 assert.deepEqual(worth([line('b',900)]),{lacks:'dish',cents:0});
});

test('of every two the cheaper one is free, without its extras',()=>{
 const promo={...base,type:'bogo'as const,percent:100,min_order_cents:0,categories:['Pizza']};
 const worth=(lines:BasketLine[],extra={})=>worthOf({...promo,...extra},{...noon,lines});
 assert.deepEqual(worth([line('a',1000)]),{lacks:'dish',cents:0});
 assert.deepEqual(worth([line('a',1000),line('b',850,1,{dishCents:700})]),{lacks:null,cents:700});
 // 10 and 9 make one pair, 5 and 4 the other: as much as two separate orders would get.
 assert.deepEqual(worth([line('a',1000),line('b',400),line('c',900),line('d',500)]),{lacks:null,cents:1300});
 assert.deepEqual(worth([line('a',1000,3)]),{lacks:null,cents:1000});
 assert.deepEqual(worth([line('a',1000,2)],{percent:50}),{lacks:null,cents:500});
 assert.deepEqual(worth([line('a',1000),line('t',300,1,{category:'Tee'})]),{lacks:'dish',cents:0});
});

test('a free dish has to be earned by the rest of the order',()=>{
 const promo={...base,type:'free_item'as const,percent:0,min_order_cents:3000,dishes:['roll','cola']};
 const worth=(lines:BasketLine[])=>worthOf(promo,{...noon,lines});
 const cola=line('cola',300),roll=line('roll',650,1,{dishCents:450});
 assert.deepEqual(worth([line('a',2800)]),{lacks:'value',cents:200});
 assert.deepEqual(worth([line('a',2800),cola]),{lacks:'value',cents:200}); // 31 euros, but 28 without the gift
 assert.deepEqual(worth([line('a',3000)]),{lacks:'dish',cents:0});
 assert.deepEqual(worth([line('a',3000),cola,roll]),{lacks:null,cents:450}); // one gift, the dearer one, its extra paid
 assert.deepEqual(worth([line('a',2700),cola,roll]),{lacks:null,cents:450});
 assert.deepEqual(worth([line('a',2400),cola,roll]),{lacks:null,cents:300}); // only the cola leaves 30 euros
});

test('promotionInput enforces type-specific and window rules',()=>{
 const ok={...base,type:'cart_percent',active:true};
 const passes=(patch:object)=>promotionInput.safeParse({...ok,...patch}).success;
 const {startsOn:_from,endsOn:_to,dishes:_dishes,categories:_categories,...short}=ok;
 assert.deepEqual(promotionInput.parse({...short,coupon:' trua15 '}),{...ok,coupon:'TRUA15',maxUses:null});
 for(const patch of [{percent:0},{days:[]},{fromTime:'15:00',toTime:'10:00'},{type:'cart_amount',amount_cents:0},{fromTime:'9:00'},{display:'coupon_only'},
  {startsOn:'2026-12-31',endsOn:'2026-12-30'},{endsOn:'31.12.2026'},{maxUses:0},{type:'item_percent'},{type:'bogo',percent:0,dishes:['a']},{type:'free_delivery'}])
  assert.equal(passes(patch),false,JSON.stringify(patch));
 for(const patch of [{type:'item_percent',dishes:['a']},{type:'bogo',percent:100,categories:['Pizza']},{type:'free_item',percent:0,dishes:['a']},{startsOn:'2026-12-31',endsOn:'2026-12-31',maxUses:50}])
  assert.equal(passes(patch),true,JSON.stringify(patch));
 for(const patch of [{type:'free_item',categories:['Pizza']},{type:'free_item',dishes:['a'],min_order_cents:0},{type:'free_item',dishes:Array.from({length:11},(_,i)=>'d'+i)}])
  assert.equal(passes(patch),false,JSON.stringify(patch));
});
