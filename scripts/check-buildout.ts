import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { createApiServer } from '../server/http.js';
import { endPool, sql } from '../server/db.js';
import { dayOf } from '../server/reservations.js';
const db = new URL(process.env.DATABASE_URL!);
assert.equal(db.hostname, '127.0.0.1');
assert.equal(db.pathname, '/tl_fulfillment_test');
process.env.SESSION_SECRET = randomUUID();
process.env.ADMIN_PASSWORD = randomUUID();
const server = createApiServer({ production: false, origins: [] });
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const addr = server.address();
assert(addr && typeof addr === 'object');
const root = 'http://127.0.0.1:' + addr.port + '/api/index?action=';
let cookie = '';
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
  if (action === 'login') cookie = r.headers.get('set-cookie')!.split(';')[0];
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
  const ann = await call(
    'admin-announcements',
    'POST',
    { kind: 'popup', media_id: asset.id, content: { title: { vi: 'Tin' } }, starts_at: '2090-01-01T00:00:00Z' },
    201,
  );
  const notice = 'admin-announcements&id=' + ann.id;
  assert.equal((await call('announcements')).length, 0);
  await call(notice, 'PATCH', { starts_at: null });
  assert.equal((await call('announcements'))[0].id, ann.id);
  await deleteAsset();
  await call(notice, 'PATCH', { ends_at: '2020-01-01T00:00:00Z' });
  assert.equal((await call('announcements')).length, 0);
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
  const [o] = await sql`SELECT id,total_cents FROM orders LIMIT 1`;
  await sql`UPDATE orders SET status='DONE' WHERE id=${o.id}`;
  const result = await call('admin-report&from=' + today + '&to=' + next + '&granularity=week');
  assert.equal(result.revenueCents, o.total_cents);
  assert.equal(result.orderCount, 2);
  assert.equal(result.reservations.confirmed, 1);
  assert.equal(result.forms.new, 1);
  await call('admin-reservations&id=' + id, 'PATCH', { status: 'cancelled' });
  assert.equal((await call(avail)).slots.length, 2);
  await call('admin-forms', 'PATCH', { id: (await call('admin-forms&status=new'))[0].id, status: 'read' });
  assert.deepEqual(await call('admin-counts'), { reservations: 0, forms: 0 });
  for (let i = 0; i < 8; i++) await call('contact', 'POST', {}, 400);
  await call('contact', 'POST', contact, 429);
  console.log(
    JSON.stringify({
      engine: db.protocol,
      task_id: ['TL-F19', 'TL-F20', 'TL-F21', 'TL-F22', 'TL-F23', 'TL-F24', 'TL-F26'],
      pass: true,
    }),
  );
} finally {
  server.close();
  await endPool();
}
