import {test} from 'node:test';
import assert from 'node:assert/strict';
import {priceOptions,type OptionGroup} from '../server/options.js';
import {optionGroupInput} from '../server/admin-contracts.js';

const meat:OptionGroup={id:'g1',name:'Chọn thịt',minSelect:1,maxSelect:1,options:[{id:'o1',name:'Bò',price_cents:0},{id:'o2',name:'Gà',price_cents:150}]};
const extras:OptionGroup={id:'g2',name:'Thêm',minSelect:0,maxSelect:0,options:[{id:'e1',name:'Trứng',price_cents:100},{id:'e2',name:'Rau',price_cents:50}]};

test('priceOptions validates counts and sums surcharge (F05/F06)',()=>{
 assert.deepEqual(priceOptions([meat],['o2']),{surchargeCents:150,extraCents:0,snapshot:[{id:'o2',name:'Gà',price_cents:150}]});
 assert.deepEqual(priceOptions([meat],['o1']),{surchargeCents:0,extraCents:0,snapshot:[{id:'o1',name:'Bò',price_cents:0}]});
 assert.ok('error' in priceOptions([meat],[])); // required group needs one
 assert.ok('error' in priceOptions([meat],['o1','o2'])); // max 1
 assert.ok('error' in priceOptions([meat],['nope'])); // unknown id
 // optional unlimited group: sum selected
 const r=priceOptions([meat,extras],['o2','e1','e2']);
 assert.deepEqual('error' in r?r:[r.surchargeCents,r.extraCents],[300,150]);
});

test('optionGroupInput enforces counts',()=>{
 const ok={id:'g1',name:'Chọn thịt',minSelect:1,maxSelect:1,options:[{id:'o1',name:'Bò',price_cents:0}]};
 assert.ok(optionGroupInput.safeParse(ok).success);
 assert.equal(optionGroupInput.safeParse({...ok,options:[]}).success,false); // need >=1 option
 assert.equal(optionGroupInput.safeParse({...ok,minSelect:2,maxSelect:1}).success,false); // max below min
 assert.equal(optionGroupInput.safeParse({...ok,minSelect:5}).success,false); // min exceeds options
});
