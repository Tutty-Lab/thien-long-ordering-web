import { z } from 'zod';

// Dish, option and group ids. A copied menu prefixes the original id with the shop's own (see seedMenu).
export const rowId=z.string().min(1).max(100);
const orderLine=z.object({
 id:rowId,
 quantity:z.number().int().min(1).max(30),
 options:z.array(rowId).max(30).default([]),
 note:z.string().trim().max(300).optional()
});
const order={
 key:z.uuid(),
 name:z.string().trim().min(2).max(120),
 phone:z.string().trim().min(7).max(30),
 address:z.string().trim().max(300).default(''),
 note:z.string().max(500).default(''),
 items:z.array(orderLine).min(1).max(50),
 coupon:z.string().trim().min(1).max(40).optional()
};
export const orderInput=z.union([
 z.object({...order,mode:z.literal('pickup').optional(),tableNumber:z.never().optional(),pickupAt:z.iso.datetime().optional()}),
 z.object({...order,mode:z.literal('table'),tableNumber:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,15}$/),
   name:z.literal('').default(''),phone:z.literal('').default(''),address:z.literal('').default('')})
]).refine(x=>new Set(x.items.map(i=>i.id+'|'+[...i.options].sort().join(','))).size===x.items.length,'Duplicate lines');
