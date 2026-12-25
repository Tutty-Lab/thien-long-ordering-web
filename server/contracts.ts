import { z } from 'zod';

// Dish, option and group ids. A copied menu prefixes the original id with the shop's own (see seedMenu).
export const rowId=z.string().min(1).max(100);
const orderLine=z.object({
 id:rowId,
 quantity:z.number().int().min(1).max(30),
 options:z.array(rowId).max(30).default([]),
 note:z.string().trim().max(300).optional()
});
/** A German postcode. */
export const zip=z.string().trim().regex(/^\d{5}$/);
const couponCode=z.string().trim().min(1).max(40);
const order={
 key:z.uuid(),
 name:z.string().trim().min(2).max(120),
 phone:z.string().trim().max(30).refine(x=>x.replace(/\D/g,'').length>=7,'Phone number too short'),
 address:z.string().trim().max(300).default(''),
 note:z.string().max(500).default(''),
 items:z.array(orderLine).min(1).max(50),
 coupon:couponCode.optional(),
 /** The total the guest saw. A higher one is refused instead of charged. */
 expectedCents:z.number().int().min(1).optional()
};
/** A phone number as one guest's, however it is typed: "0170 111-1111" and "+49 (0)170 1111111" are the same. */
export const phoneKey=(phone:string)=>phone.replace(/[^\d+]/g,'').replace(/^(?:\+|00)490?/,'0');
export const orderInput=z.union([
 z.object({...order,mode:z.literal('pickup').optional(),tableNumber:z.never().optional(),pickupAt:z.iso.datetime().optional()}),
 z.object({...order,mode:z.literal('table'),tableNumber:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/),
   name:z.literal('').default(''),phone:z.literal('').default(''),address:z.literal('').default('')}),
 // Brought by the shop's own driver. `pickupAt` is then the time it should arrive.
 z.object({...order,mode:z.literal('delivery'),tableNumber:z.never().optional(),pickupAt:z.iso.datetime().optional(),
   street:z.string().trim().min(3).max(120).regex(/^[^\n]*\d[^\n]*$/,'House number missing'),zip,extra:z.string().trim().max(120).regex(/^[^\n]*$/).default(''),address:z.literal('').default('')}),
 // Dishes for a table that is booked already: the booking says who comes, and when.
 z.object({...order,mode:z.literal('booking'),booking:z.uuid(),tableNumber:z.never().optional(),
   name:z.literal('').default(''),phone:z.literal('').default(''),address:z.literal('').default('')})
]).refine(x=>new Set(x.items.map(i=>i.id+'|'+[...i.options].sort().join(','))).size===x.items.length,'Duplicate lines');
/** The basket is priced as an order would be, so the code is checked against the same dishes. */
export const couponInput=z.object({code:couponCode,items:order.items,mode:z.enum(['pickup','table','delivery']).default('pickup'),pickupAt:z.iso.datetime().optional()});
