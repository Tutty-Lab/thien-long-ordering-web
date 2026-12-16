import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isCategoryOpen} from '../server/promotions.js';
import {categoryUpdateInput} from '../server/admin-contracts.js';

test('isCategoryOpen honours hidden, schedule window and days (F02+F03)',()=>{
 const base={hidden:false,scheduleEnabled:false,days:[],fromTime:'10:00',toTime:'15:00'};
 // no schedule -> always open
 assert.equal(isCategoryOpen(base,{day:3,time:'20:00'}),true);
 // hidden -> never open
 assert.equal(isCategoryOpen({...base,hidden:true},{day:3,time:'12:00'}),false);
 const lunch={hidden:false,scheduleEnabled:true,days:[0,1,2,3,4],fromTime:'10:00',toTime:'15:00'};
 assert.equal(isCategoryOpen(lunch,{day:0,time:'12:00'}),true);   // Mon noon
 assert.equal(isCategoryOpen(lunch,{day:0,time:'10:00'}),true);   // inclusive start
 assert.equal(isCategoryOpen(lunch,{day:0,time:'15:00'}),false);  // exclusive end
 assert.equal(isCategoryOpen(lunch,{day:0,time:'09:59'}),false);  // before window
 assert.equal(isCategoryOpen(lunch,{day:5,time:'12:00'}),false);  // Saturday excluded
});

test('categoryUpdateInput enforces schedule rules',()=>{
 const ok={name:'Menu trưa',hidden:false,scheduleEnabled:true,days:[0,1,2,3,4],fromTime:'10:00',toTime:'15:00'};
 assert.ok(categoryUpdateInput.safeParse(ok).success);
 assert.ok(categoryUpdateInput.safeParse({...ok,scheduleEnabled:false,days:[]}).success); // no schedule, days may be empty
 for(const patch of [{days:[]},{fromTime:'15:00',toTime:'10:00'},{name:'Ưu đãi'},{fromTime:'9:00'}])
  assert.equal(categoryUpdateInput.safeParse({...ok,...patch}).success,false);
});
