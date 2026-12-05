import {test} from 'node:test';
import assert from 'node:assert/strict';
import {berlinParts,isWithinWindow,pickAutoPromotion,type Promotion} from '../server/promotions.js';
import {promotionInput} from '../server/admin-contracts.js';

const base:Promotion={id:'p',name:'Giảm trưa',description:'',type:'cart_percent',percent:15,amount_cents:0,min_order_cents:1500,orderMode:'any',customer:'any',oncePerCustomer:false,exclusive:false,display:'limited',days:[0,1,2,3,4],fromTime:'10:00',toTime:'15:00',coupon:'',active:true,used:0};

test('berlinParts returns a weekday index and HH:MM string',()=>{
 const {day,time}=berlinParts(new Date('2026-11-27T12:30:00Z'));
 assert.ok(day>=0&&day<=6);
 assert.match(time,/^([01]\d|2[0-3]):[0-5]\d$/);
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
 const ctx={day:0,time:'12:00',subtotalCents:2000,orderMode:'pickup'as const};
 assert.equal(pickAutoPromotion([base],ctx)?.discountCents,300);           // 15% of 2000
 assert.equal(pickAutoPromotion([base],{...ctx,subtotalCents:1000}),null); // below minimum
 assert.equal(pickAutoPromotion([base],{...ctx,time:'16:00'}),null);       // outside window
 assert.equal(pickAutoPromotion([{...base,active:false}],ctx),null);       // paused
});

test('pickAutoPromotion picks the largest discount and keeps the total positive',()=>{
 const ten={...base,id:'ten',percent:10};
 const twenty={...base,id:'tw',percent:20};
 const ctx={day:1,time:'11:00',subtotalCents:3000,orderMode:'pickup'as const};
 assert.equal(pickAutoPromotion([ten,twenty],ctx)?.promo.id,'tw');
 const huge={...base,id:'amt',type:'cart_amount'as const,percent:0,amount_cents:999999};
 assert.equal(pickAutoPromotion([huge],{...ctx,subtotalCents:2000})?.discountCents,1999);
});

test('promotionInput enforces type-specific and window rules',()=>{
 const ok={id:'p',name:'Giảm trưa',description:'',type:'cart_percent',percent:15,amount_cents:0,min_order_cents:1500,orderMode:'pickup',customer:'any',oncePerCustomer:false,exclusive:false,display:'limited',days:[0,1,2,3,4],fromTime:'10:00',toTime:'15:00',coupon:'',active:true};
 assert.ok(promotionInput.safeParse(ok).success);
 for(const patch of [{percent:0},{display:'limited',days:[]},{fromTime:'15:00',toTime:'10:00'},{type:'cart_amount',amount_cents:0},{display:'coupon_only',coupon:''},{fromTime:'9:00'}])
  assert.equal(promotionInput.safeParse({...ok,...patch}).success,false);
});
