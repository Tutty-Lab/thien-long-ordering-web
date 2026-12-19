import {test} from 'node:test';
import assert from 'node:assert/strict';
import {orderInput} from '../server/contracts.js';
const order={key:'62f46340-b45a-49a2-9387-2f6af2dfd600',items:[{id:'1',quantity:1,note:' No chili '}]};
test('TL-checkout-fulfillment pickup needs contact, no delivery address',()=>{
 const pickup={...order,name:'Test',phone:'0123456789'};
 assert.equal(orderInput.parse(pickup).address,'');
 assert.equal(orderInput.parse({...pickup,mode:'pickup'}).items[0].note,'No chili');
 assert.ok(!orderInput.safeParse({...pickup,phone:''}).success);
 assert.ok(!orderInput.safeParse({...pickup,tableNumber:'A2'}).success);
});
test('TL-checkout-fulfillment table and per-item notes',()=>{
 const table={...order,mode:'table',tableNumber:'A2'};
 assert.equal(orderInput.parse(table).tableNumber,'A2');
 for(const tableNumber of ['',undefined,'!','X'.repeat(17)]) assert.ok(!orderInput.safeParse({...table,tableNumber}).success);
 assert.ok(!orderInput.safeParse({...table,items:[{id:'1',quantity:1,note:'x'.repeat(301)}]}).success);
});
