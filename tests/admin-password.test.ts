import {test} from 'node:test';
import assert from 'node:assert/strict';
import {adminConfigured} from '../server/security.js';
test('admin accepts six characters and requires a separate signing secret',()=>{
  const secret='s'.repeat(32);
  assert.equal(adminConfigured('six-ok',secret),true);
  assert.equal(adminConfigured('short',secret),false);
  assert.equal(adminConfigured('six-ok','short'),false);
  assert.equal(adminConfigured('long-password',secret),true);
});
