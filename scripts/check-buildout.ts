import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createApiServer } from '../server/http.js';
import { endPool, sql } from '../server/db.js';
import { dayOf } from '../server/reservations.js';
const worker = process.argv.includes('--worker');
const db = new URL(worker ? 'sqlite://127.0.0.1/tl_fulfillment_test' : process.env.DATABASE_URL!);
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.pathname, '/tl_fulfillment_test');
process.env.SESSION_SECRET = randomUUID();
process.env.ADMIN_PASSWORD = randomUUID();
const server = createApiServer({ production: false, origins: [] });
let simulator: { dispose: () => Promise<void> } | undefined;
let root: string;
if (worker) {
  const { startWorker } = await import('./worker-harness.js');
  const locked = await startWorker({});
  try {
    const endpoint = locked.root;
    assert.equal((await (await fetch(endpoint+'menu')).json()).length,348);
    assert.equal((await (await fetch(endpoint+'restaurant')).json()).acceptingNow,false);
    assert.equal((await fetch(endpoint+'orders',{method:'POST'})).status,503);
    assert.equal((await fetch(endpoint+'login',{method:'POST'})).status,503);
    assert.equal((await fetch(endpoint+'login',{method:'POST',headers:{Origin:'https://example.org'}})).status,403);
  } finally { await locked.dispose(); }
  const running = await startWorker({SESSION_SECRET:process.env.SESSION_SECRET,ADMIN_PASSWORD:process.env.ADMIN_PASSWORD});
  simulator = running;
  root = running.root;
} else {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  assert(addr && typeof addr === 'object');
  root = 'http://127.0.0.1:' + addr.port + '/api/index?action=';
}
let cookie = '';
let writesLeft=180;
async function call(action: string, method = 'GET', body?: unknown, expected = 200) {
  const r = await fetch(root + action, {
    method,
    headers: { cookie: action.startsWith('admin-') ? cookie : '', 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await r.json();
  assert.equal(
    r.status,
    expected,
    method + ' ' + action + ' got ' + r.status + ' ' + (data?.error || '') + ' ' + (data?.field || ''),
  );
  if (expected === 429) {
    const wait=Number(r.headers.get('retry-after'));
    // Windows are per policy: 5 minutes by default, 10 for public forms, 15 for password attempts.
    assert.ok(wait>0&&wait<=900);
    assert.equal(r.headers.get('ratelimit-remaining'),'0');
    assert.equal(r.headers.get('ratelimit-reset'),String(wait));
  }
  if(action.startsWith('admin-')&&action!=='admin-password'&&method!=='GET'&&expected!==401){
    assert.equal(r.headers.get('ratelimit-limit'),'180');
    writesLeft=Math.max(0,writesLeft-1);
    assert.equal(r.headers.get('ratelimit-remaining'),String(writesLeft));
  }
  if (action === 'admin-password' && r.ok) assert.match(r.headers.get('set-cookie')??'', /tl_admin=;.*Max-Age=0/);
  if (action === 'login' && r.ok) cookie = r.headers.get('set-cookie')!.split(';')[0];
  return data;
}
try {
  for (const action of [
    'admin-reservations',
    'admin-reservation-settings',
    'admin-pages',
    'admin-page',
    'admin-page-blocks',
    'admin-page-reorder',
    'admin-media',
    'admin-posts',
    'admin-forms',
    'admin-report',
    'admin-counts',
    'admin-announcements',
  ])
    await call(action, 'GET', undefined, 401);
  await call('login', 'POST', { username: 'admin', password: process.env.ADMIN_PASSWORD });
  if (worker) {
    assert.equal((await call('menu')).length,348);
    const order = {key: randomUUID(),name:'Test',phone:'0123456789',items:[{id:'vorspeisen-001',quantity:1}]};
    const settings = await call('admin-settings');
    assert.equal(settings.accepting,false);
    assert.equal((await call('restaurant')).acceptingNow,false);
    await call('orders','POST',order,409);
    assert.equal(settings.holidays.length,2,'the announced closing days are in the settings');
    await call('admin-settings','PUT',{...settings,accepting:true,holidays:[]});
    assert.equal((await call('restaurant')).acceptingNow,true);
    const result = await call('orders','POST',order,201);
    assert.equal(result.total,4.9);
    assert.equal((await call('orders','POST',order)).id,result.id);
    await call('orders','POST',{key:randomUUID(),mode:'table',tableNumber:'3',items:order.items},201);
    await call('admin-page&slug=home','PUT',{status:'invalid'},400);
    assert.equal((await call('admin-pages&slug=home')).id,undefined,'rollback after failed page insert');
  }
  const data =
    'data:image/png;base64,' +
    (
      await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } })
        .png()
        .toBuffer()
    ).toString('base64');
  await call('admin-media', 'POST', { filename: 'a', data: 'data:image/svg+xml;base64,AAAA' }, 400);
  const asset = await call('admin-media', 'POST', { filename: 'dish.png', data }, 201);
  const response = await fetch(root + 'media&id=' + asset.id);
  assert.equal(response.headers.get('content-type'), 'image/webp');
  assert.match(response.headers.get('cache-control')!, /max-age/);
  assert.equal((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width, 8);
  const deleteAsset = (status = 409) => call('admin-media&id=' + asset.id, 'DELETE', undefined, status);
  await call('admin-media', 'PATCH', { id: asset.id, alt: { vi: 'Ảnh' } });
  assert.equal((await call('admin-media&q=dish')).items[0].alt.vi, 'Ảnh');
  const menu = {
    id: 'test-dish',
    name: 'Dish',
    price_cents: 300,
    category: (await call('admin-categories'))[0].name,
    description: '',
    image: asset.url,
    available: false,
    sale_cents: null,
  };
  await call('admin-menu', 'POST', menu, 201);
  await deleteAsset();
  await call('admin-menu', 'PUT', { ...menu, image: '' });
  const slug = '&slug=home',
    edit = 'admin-page' + slug,
    page = 'page' + slug;
  const block = { id: randomUUID(), type: 'image', data: { images: [asset.id] }, sort: 0, visible: true };
  const meta = { title: { vi: 'Trang' }, seo_title: { de: 'Test SEO' }, status: 'published' };
  await call(edit, 'PUT', {
    ...meta,
    status: 'draft',
    blocks: [block, { ...block, id: randomUUID(), visible: false }],
  });
  assert.equal(await call(page), null);
  await call(edit, 'PUT', meta);
  assert.equal((await call(page)).blocks.length, 1);
  assert.equal((await call(page)).mediaAlt[asset.id].vi, 'Ảnh');
  assert.equal((await call(page)).seo_title.de, 'Test SEO');
  const hidden = (await call('admin-pages' + slug)).blocks.find((b: { visible: boolean }) => !b.visible);
  const ordered = await call('admin-page-reorder' + slug, 'PATCH', { order: [hidden.id, block.id] });
  assert.equal(ordered.blocks[0].id, hidden.id);
  await call('admin-page-reorder' + slug, 'PATCH', { order: [block.id, block.id] }, 400);
  await call('admin-page-blocks&id=' + block.id, 'DELETE');
  assert.equal((await call(page)).blocks.length, 1);
  await call(edit, 'PUT', { ...meta, blocks: [], status: 'draft' });
  await deleteAsset();
  await call(edit, 'PUT', meta);
  const post = { slug: 'test-post', title: { de: 'News' }, body: { de: 'Hallo' }, cover_media_id: asset.id };
  const p = await call('admin-posts', 'POST', post, 201);
  await call('admin-posts', 'POST', post, 409);
  await call('posts&slug=test-post', 'GET', undefined, 404);
  const article = 'admin-posts&id=' + p.id;
  await call(article, 'PATCH', { status: 'published', published_at: '2090-01-01T00:00:00Z' });
  assert.equal((await call('posts')).length, 0);
  await call(article, 'PATCH', { published_at: null });
  assert.equal((await call('posts&slug=test-post')).title.de, 'News');
  await deleteAsset();
  await call(article, 'DELETE');
  const visibleNotices=async()=> (await call('announcements')).map((item:{id:string})=>item.id).sort();
  const baseline=await visibleNotices();
  const ann = await call(
    'admin-announcements',
    'POST',
    { kind: 'popup', media_id: asset.id, content: { title: { vi: 'Tin' } }, starts_at: '2090-01-01T00:00:00Z' },
    201,
  );
  const notice = 'admin-announcements&id=' + ann.id;
  assert.deepEqual(await visibleNotices(),baseline);
  await call(notice, 'PATCH', { starts_at: null });
  assert.deepEqual(await visibleNotices(),[...baseline,ann.id].sort());
  await deleteAsset();
  await call(notice, 'PATCH', { ends_at: '2020-01-01T00:00:00Z' });
  assert.deepEqual(await visibleNotices(),baseline);
  await call(notice, 'DELETE');
  await deleteAsset(200);
  const today = dayOf(new Date()),
    next = new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10);
  const avail = 'reservation-availability&date=' + next;
  await call(avail, 'GET', undefined, 403);
  await call('reservations', 'POST', {}, 403);
  const settings = 'admin-reservation-settings';
  await call(settings, 'PUT', {
    ...(await call(settings)),
    reservations_enabled: true,
    capacity_per_slot: 4,
    schedule: Array(7).fill([['12:00', '13:00']]),
  });
  const slot = (await call(avail)).slots[0];
  const booking = { name: 'Demo', phone: '0123456789', party_size: 4, reserved_at: slot.at, key: randomUUID() };
  await call(
    'reservations',
    'POST',
    { ...booking, reserved_at: new Date(Date.parse(slot.at) - 60000).toISOString() },
    409,
  );
  const keys = [booking.key, randomUUID()];
  const attempts = await Promise.all(
    keys.map((key) =>
      fetch(root + 'reservations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...booking, key }),
      }),
    ),
  );
  assert.deepEqual(attempts.map((x) => x.status).sort(), [201, 409]);
  const won = attempts.findIndex((a) => a.status === 201);
  const id = (await attempts[won].json()).id;
  assert.equal((await call('reservations', 'POST', { ...booking, key: keys[won] })).id, id);
  assert.equal((await call(avail)).slots.length, 1);
  const contact = { name: 'Test', email: 'local@example.org', message: 'Test message' };
  await call('contact', 'POST', { ...contact, website: 'bot' }, 400);
  await call('contact', 'POST', contact, 201);
  assert.deepEqual(await call('admin-counts'), { reservations: 1, forms: 1 });
  await call('admin-reservations&id=' + id, 'PATCH', { status: 'confirmed' });
  assert.equal((await call('admin-reservations&from=' + next + '&to=' + next + '&status=confirmed'))[0].id, id);
  const [o] = worker ? await call('admin-orders') : await sql`SELECT id,total_cents FROM orders LIMIT 1`;
  if (worker) await call('admin-orders','PATCH',{id:o.id,status:'DONE'});
  else await sql`UPDATE orders SET status='DONE' WHERE id=${o.id}`;
  const result = await call('admin-report&from=' + today + '&to=' + next + '&granularity=week');
  assert.equal(result.revenueCents, o.total_cents);
  assert.equal(result.orderCount, 2);
  assert.equal(result.reservations.confirmed, 1);
  assert.equal(result.forms.new, 1);
  // Who books is a customer too. A guest is not forgotten while the table waits.
  const booker = async () => (await call('admin-customers')).find((x: { phone: string }) => x.phone === booking.phone);
  assert.deepEqual([(await booker()).name, (await booker()).bookings], ['Demo', 1]);
  await call('admin-customers', 'DELETE', { phone: booking.phone }, 409);
  await call('admin-reservations&id=' + id, 'PATCH', { status: 'cancelled' });
  assert.equal((await booker()).bookings, 0);
  assert.equal((await call(avail)).slots.length, 2);
  await call('admin-forms', 'PATCH', { id: (await call('admin-forms&status=new'))[0].id, status: 'read' });
  assert.deepEqual(await call('admin-counts'), { reservations: 0, forms: 0 });
  for (const { id } of await call('admin-orders')) await call('admin-orders', 'PATCH', { id, status: 'DONE' });
  await call('admin-customers', 'DELETE', { phone: '+49 123456789' });
  assert.deepEqual([await booker(), (await call('admin-reservations&from=' + next + '&to=' + next))[0].name], [undefined, '']);
  const [letter] = await call('admin-forms');
  await call('admin-forms', 'DELETE', { id: letter.id });
  await call('admin-forms', 'DELETE', { id: letter.id }, 404);
  assert.deepEqual(await call('admin-forms'), []);
  for (let i = 0; i < 8; i++) await call('contact', 'POST', {}, 400);
  await call('contact', 'POST', contact, 429);
  // The first report above used one request. Throttling reports must not block other admin tasks.
  for(let i=1;i<30;i++)await call('admin-report&from='+today+'&to='+next+'&granularity=week');
  await call('admin-report&from='+today+'&to='+next+'&granularity=week','GET',undefined,429);
  await call('admin-counts');
  // Incomplete writes consume capacity but must not modify orders.
  const capacity=writesLeft;
  for(let i=0;i<capacity;i++)await call('admin-orders','PATCH',{},400);
  await call('admin-menu','POST',{},429);
  await call('admin-orders');
  const oldPassword=process.env.ADMIN_PASSWORD;
  const newPassword=randomUUID().slice(0,6);
  const change = (currentPassword:string,next:string,status:number) =>
    call('admin-password','POST',{currentPassword,newPassword:next},status);
  const priorCookie=cookie;
  cookie='';
  await change(oldPassword,newPassword,401);
  cookie=priorCookie;
  await change('incorrect',newPassword,403);
  await change(oldPassword,'short',400);
  await change(oldPassword,newPassword,200);
  await call('admin-orders','GET',undefined,401);
  await call('login','POST',{username:'admin',password:oldPassword},401);
  await call('login','POST',{username:'admin',password:newPassword});
  await call('admin-counts');
  const replacement=randomUUID();
  await change(newPassword,replacement,200);
  await call('admin-counts','GET',undefined,401);
  await call('login','POST',{username:'admin',password:newPassword},401);
  await call('login','POST',{username:'admin',password:replacement});
  await call('admin-counts');
  await change(replacement,replacement,400);
  await change(replacement,randomUUID(),429);
  await call('admin-counts');
  console.log(
    JSON.stringify({
      engine: db.protocol,
      task_id: ['TL-F19', 'TL-F20', 'TL-F21', 'TL-F22', 'TL-F23', 'TL-F24', 'TL-F26','TL-ADMIN-PASSWORD','TL-ADMIN-WORKSPACE'],
      pass: true,
    }),
  );
} finally {
  if (simulator) await simulator.dispose();
  else server.close();
  await endPool();
}
