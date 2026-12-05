import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import type {AddressInfo} from 'node:net';
import {createApiServer} from '../server/http.js';

test('standalone API exposes health and sessions without serving frontend; enforces origins and JSON',async()=>{
 const origin='http://127.0.0.1:5174';
 const server=createApiServer({production:false,origins:[origin],ready:async()=>{throw Error('test DB offline');}});
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const base='http://127.0.0.1:'+(server.address() as AddressInfo).port;
 try{
  const health=await fetch(base+'/health');assert.equal(health.status,200);assert.equal((await health.json()).service,'thienlong-api');
  assert.equal((await fetch(base+'/health/ready')).status,503);
  assert.equal((await fetch(base+'/')).status,404);
  const session=await fetch(base+'/api/index?action=session',{headers:{Origin:origin}});assert.deepEqual(await session.json(),{authenticated:false});assert.equal(session.headers.get('access-control-allow-origin'),origin);assert.equal(session.headers.get('access-control-allow-credentials'),'true');
  const denied=await fetch(base+'/api/index?action=session',{headers:{Origin:'https://untrusted.example'}});assert.equal(denied.status,403);assert.equal(denied.headers.get('access-control-allow-origin'),null);
  assert.equal((await fetch(base+'/api/index?action=session',{method:'OPTIONS',headers:{Origin:origin}})).status,204);
  assert.equal((await fetch(base+'/api/index?action=orders',{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{invalid'})).status,400);
 }finally{await new Promise<void>((resolve,reject)=>{server.close(error=>error?reject(error):resolve());server.closeIdleConnections();});}
});
