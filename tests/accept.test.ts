import {test} from 'node:test';
import assert from 'node:assert/strict';
import {isAcceptingNow,type AcceptWindow} from '../server/promotions.js';
import {restaurantInput} from '../server/admin-contracts.js';

test('isAcceptingNow: master toggle then per-day windows (F09)',()=>{
 assert.equal(isAcceptingNow({accepting:false,acceptSchedule:null},{day:2,time:'12:00'}),false);
 assert.equal(isAcceptingNow({accepting:true,acceptSchedule:null},{day:2,time:'03:00'}),true); // no schedule = always
 const sched:AcceptWindow[][]=[
  [['11:00','15:00'],['16:30','22:00']], // Mon
  [],[],[],[],[],[],
 ];
 assert.equal(isAcceptingNow({accepting:true,acceptSchedule:sched},{day:0,time:'12:00'}),true);
 assert.equal(isAcceptingNow({accepting:true,acceptSchedule:sched},{day:0,time:'15:30'}),false); // gap
 assert.equal(isAcceptingNow({accepting:true,acceptSchedule:sched},{day:0,time:'17:00'}),true);
 assert.equal(isAcceptingNow({accepting:true,acceptSchedule:sched},{day:1,time:'12:00'}),false); // Tue has no window
});

test('restaurantInput accepts accepting + acceptSchedule and rejects bad windows',()=>{
 const base={name:'Thiên Long',address:'Olgastraße 5',phone:'',preparation_minutes:20};
 assert.ok(restaurantInput.safeParse(base).success); // defaults accepting/schedule
 const sched=[[['11:00','15:00']],[],[],[],[],[],[]];
 assert.ok(restaurantInput.safeParse({...base,accepting:false,acceptSchedule:sched}).success);
 assert.equal(restaurantInput.safeParse({...base,acceptSchedule:[[['15:00','11:00']],[],[],[],[],[],[]]}).success,false); // end before start
 assert.equal(restaurantInput.safeParse({...base,acceptSchedule:[[['11:00','15:00']]]}).success,false); // not 7 days
});
