// End-to-end check of shop isolation and the operator (superadmin) API, on the built Worker with a
// throwaway database and random credentials. Run through `npm run test:worker`.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { startWorker } from './worker-harness.js';

const bootstrap = randomUUID();
const operator = randomUUID() + randomUUID();
const { worker, root, dispose } = await startWorker({
  SESSION_SECRET: randomUUID() + randomUUID(),
  ADMIN_PASSWORD: bootstrap,
  PROVISION_SECRET: operator,
});

type Options = { method?: string; body?: unknown; cookie?: string; bearer?: string; expected?: number };
async function call(action: string, { method, body, cookie, bearer, expected = 200 }: Options = {}) {
  const verb = method ?? (body === undefined ? 'GET' : 'POST');
  const res = await fetch(root + action, {
    method: verb,
    headers: {
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
      ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json();
  assert.equal(res.status, expected, `${verb} ${action} got ${res.status} ${data?.error ?? ''}`);
  return { data, setCookie: res.headers.get('set-cookie') ?? '' };
}
const cookieOf = (header: string) => header.split(';')[0];
const signIn = async (password: string, tenant = '') =>
  cookieOf(
    (await call('login' + (tenant && '&tenant=' + tenant), { body: { username: 'admin', password } })).setCookie,
  );
const signedIn = async (cookie: string, tenant = '') =>
  (await call('session' + (tenant && '&tenant=' + tenant), { cookie })).data.authenticated;

try {
  // --- Operator sign-in ---
  await call('tenants', { expected: 401 });
  await call('tenants', { bearer: bootstrap, expected: 401 });
  assert.deepEqual((await call('super-session')).data, { authenticated: false, configured: true });
  await call('super-login', { body: { secret: bootstrap }, expected: 401 });
  const login = await call('super-login', { body: { secret: operator } });
  assert.match(login.setCookie, /^tl_super=[^;]+; HttpOnly; Secure; SameSite=Strict; Path=\/; Max-Age=28800$/);
  const boss = cookieOf(login.setCookie);
  assert.equal((await call('super-session', { cookie: boss })).data.authenticated, true);
  assert.equal((await call('tenants', { bearer: operator })).data.length, 1);

  const flagship = await signIn(bootstrap);
  assert.match(flagship, /^tl_admin=/);
  await call('tenants', { cookie: flagship, expected: 401 }); // a shop owner is not an operator
  await call('tenants', { cookie: flagship.replace('tl_admin=', 'tl_super='), expected: 401 });
  await call('admin-orders', { cookie: boss, expected: 401 }); // nor is the operator cookie a shop session

  // --- Provisioning ---
  const shop = { slug: 'pho-test', name: 'Phố Test', domain: 'https://www.Pho-Test.de/menu' };
  for (const bad of [{ slug: 'Phố' }, { slug: 'admin' }, { name: '' }, { domain: 'not a domain' }])
    await call('provision-tenant', { cookie: boss, body: { ...shop, ...bad }, expected: 400 });
  await call('provision-tenant', { cookie: flagship, body: shop, expected: 401 });
  const created = (await call('provision-tenant', { cookie: boss, body: shop, expected: 201 })).data;
  assert.ok(created.adminPassword.length >= 20);
  const again = await call('provision-tenant', { cookie: boss, body: { ...shop, domain: '' }, expected: 409 });
  assert.equal(again.data.reason, 'slug-taken');
  const clash = await call('provision-tenant', { cookie: boss, body: { ...shop, slug: 'other' }, expected: 409 });
  assert.equal(clash.data.reason, 'domain-taken');
  for (const domain of ['thienlongparadies.de', 'pho.thien-long.de', 'thien-long.pages.dev'])
    assert.equal((await call('update-tenant', { cookie: boss, body: { id: 'pho-test', domain }, expected: 409 })).data.reason, 'domain-taken');
  assert.equal((await call('tenants', { cookie: boss })).data.length, 2, 'a refused shop leaves nothing behind');

  // --- One shop's session never opens another ---
  await call('login&tenant=pho-test', { body: { username: 'admin', password: bootstrap }, expected: 401 });
  const own = await signIn(created.adminPassword, 'pho-test');
  assert.match(own, /^tl_admin_pho-test=/);
  assert.equal(await signedIn(own, 'pho-test'), true);
  assert.equal(await signedIn(own), false);
  assert.equal(await signedIn(flagship, 'pho-test'), false);
  const token = (cookie: string) => cookie.slice(cookie.indexOf('=') + 1);
  assert.equal(await signedIn('tl_admin_pho-test=' + token(flagship), 'pho-test'), false);
  assert.equal(await signedIn('tl_admin=' + token(own)), false);
  const both = flagship + '; ' + own;
  assert.deepEqual([await signedIn(both), await signedIn(both, 'pho-test')], [true, true]);

  // --- Data stays with its shop ---
  assert.equal((await call('menu&tenant=pho-test')).data.length, 0);
  assert.equal((await call('seed-menu', { cookie: boss, body: { target: 'pho-test' } })).data.items, 348);
  assert.equal(
    (await call('seed-menu', { cookie: boss, body: { target: 'pho-test' }, expected: 409 })).data.reason,
    'target-not-empty',
  );
  // Copied ids carry the shop's prefix. A copy of a copy swaps that prefix, so ids stop growing.
  type Dish = { id: string; optionGroups: { minSelect: number; options: { id: string }[] }[] };
  const menuOf = async (slug: string): Promise<Dish[]> => (await call('menu&tenant=' + slug)).data;
  const menu = await menuOf('pho-test');
  const idLength = (x: Dish) =>
    Math.max(...[x.id, ...x.optionGroups.flatMap((g) => g.options.map((o) => o.id))].map((id) => id.length));
  await call('provision-tenant', { cookie: boss, body: { slug: 'pho-copy', name: 'Phố Copy' }, expected: 201 });
  await call('seed-menu', { cookie: boss, body: { target: 'pho-copy', source: 'pho-test' } });
  assert.deepEqual((await menuOf('pho-copy')).map(idLength).sort(), menu.map(idLength).sort());
  await call('deprovision-tenant', { cookie: boss, body: { id: 'pho-copy', confirm: 'pho-copy' } });

  // A photo from the source shop's library becomes the copy's own: the owner can edit the dish, and
  // neither shop can take the photo away from the other.
  const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'red' } }).png().toBuffer();
  const photo = (
    await call('admin-media&tenant=pho-test', {
      cookie: own,
      body: { filename: 'pho.png', data: 'data:image/png;base64,' + red.toString('base64') },
      expected: 201,
    })
  ).data;
  const [pictured, twin] = (await call('admin-menu&tenant=pho-test', { cookie: own })).data;
  const save = (tenant: string, cookie: string, item: Record<string, unknown>) =>
    call('admin-menu&tenant=' + tenant, { cookie, method: 'PUT', body: item });
  for (const item of [pictured, twin]) await save('pho-test', own, { ...item, image: photo.url, allergens: ['milk'], marks: ['halal'] });
  const copy = (await call('provision-tenant', { cookie: boss, body: { slug: 'pho-copy', name: 'Phố Copy' }, expected: 201 })).data;
  await call('seed-menu', { cookie: boss, body: { target: 'pho-copy', source: 'pho-test' } });
  const theirs = await signIn(copy.adminPassword, 'pho-copy');
  const copied = (await call('admin-menu&tenant=pho-copy', { cookie: theirs })).data.filter((x: { image: string }) => x.image.startsWith('/api/'));
  assert.deepEqual(copied.map((x: { name: string }) => x.name).sort(), [pictured.name, twin.name].sort());
  assert.deepEqual(copied.map((x: { allergens: unknown; marks: unknown }) => [x.allergens, x.marks]), [[null, []], [null, []]], 'another kitchen states its own allergens');
  assert.equal(new Set([photo.url, ...copied.map((x: { image: string }) => x.image)]).size, 2, 'one photo of its own for both dishes');
  await save('pho-copy', theirs, { ...copied[0], price_cents: 1234 });
  const shelf = (await call('admin-media&tenant=pho-copy', { cookie: theirs })).data;
  assert.deepEqual([shelf.total, shelf.items[0].filename], [1, photo.filename]);
  await call('admin-media&tenant=pho-copy&id=' + shelf.items[0].id, { cookie: theirs, method: 'DELETE', expected: 409 });
  for (const item of [pictured, twin]) await save('pho-test', own, item);
  await call('admin-media&tenant=pho-test&id=' + photo.id, { cookie: own, method: 'DELETE' });
  assert.equal((await fetch(root.replace(/index.*/, copied[0].image.replace(/^\/api\//, '')))).headers.get('content-type'), 'image/webp');
  await call('deprovision-tenant', { cookie: boss, body: { id: 'pho-copy', confirm: 'pho-copy' } });

  const dish = menu.find((x) => !x.optionGroups.length)!;
  const longest = menu.reduce((a, b) => (idLength(b) > idLength(a) ? b : a));
  await call('admin-menu', { cookie: flagship, method: 'PATCH', body: { id: dish.id, available: false }, expected: 404 });
  const settings = (await call('admin-settings&tenant=pho-test', { cookie: own })).data;
  await call('admin-settings&tenant=pho-test', {
    cookie: own,
    method: 'PUT',
    body: { ...settings, address: 'Teststr. 1', phone: '07321 1', accepting: true },
  });
  assert.equal((await call('restaurant')).data.acceptingNow, false, 'the flagship keeps its own switch');
  const order = (
    await call('orders&tenant=pho-test', {
      body: { key: randomUUID(), name: 'Test', phone: '0123456789', items: [{ id: dish.id, quantity: 1 }] },
      expected: 201,
    })
  ).data;
  const options = longest.optionGroups.flatMap((g) => g.options.slice(0, g.minSelect).map((o) => o.id));
  await call('orders&tenant=pho-test', {
    body: { key: randomUUID(), name: 'Test', phone: '0123456789', items: [{ id: longest.id, quantity: 1, options }] },
    expected: 201,
  });
  assert.equal((await call('admin-orders', { cookie: flagship })).data.length, 0);
  assert.ok((await call('admin-orders&tenant=pho-test', { cookie: own })).data.some((x: { id: string }) => x.id === order.id));
  await call('order&id=' + order.id, { expected: 404 });
  await call('order&id=' + order.id + '&tenant=pho-test');

  // --- Overview, rename, domain routing, switching off ---
  const row = async () =>
    (await call('tenants', { cookie: boss })).data.find((x: { slug: string }) => x.slug === 'pho-test');
  const overview = await row();
  assert.deepEqual(
    [overview.menu_items, overview.orders_today, overview.orders_30d, overview.revenue_30d_cents, overview.flagship],
    [348, 2, 2, 0, false],
  );
  assert.deepEqual(overview.setup, {
    contact: true,
    menu: true,
    allergens: false,
    hours: false,
    password: true,
    alerts: false,
    legal: false,
    live: true,
  });
  const dishes = (await call('admin-menu&tenant=pho-test', { cookie: own })).data as { id: string }[];
  await call('admin-allergens&tenant=pho-test', { cookie: own, method: 'PUT', body: { ids: dishes.map((x) => x.id), allergens: [] } });
  assert.equal((await row()).setup.allergens, true, 'every dish is stated');
  const visit = async (host: string) => {
    const res = await worker.dispatchFetch('https://' + host + '/api/index?action=restaurant');
    return res.ok ? ((await res.json()) as { name: string }).name : res.status;
  };
  const byHost = () => visit('www.pho-test.de');
  assert.equal(await byHost(), 'Phố Test');
  await call('update-tenant', { cookie: boss, body: { id: 'pho-test', name: 'Phố Mới' } });
  assert.equal(await byHost(), 'Phố Mới');
  await call('update-tenant', { cookie: boss, body: { id: 'thien-long', domain: 'pho-test.de' }, expected: 409 });
  await call('update-tenant', { cookie: boss, body: { id: 'thien-long', active: false }, expected: 409 });
  await call('update-tenant', { cookie: boss, body: { id: 'pho-test', active: false } });
  await call('menu&tenant=pho-test', { expected: 404 });
  // Its address, and any other nobody uses, must not turn into the flagship and take orders for it.
  assert.deepEqual([await byHost(), await visit('nobody.example')], [404, 404]);
  assert.deepEqual([await visit('thienlongparadies.de'), await visit('thien-long.pages.dev')], ['Thiên Long', 'Thiên Long']);
  await call('menu&tenant=ph%C3%B6', { expected: 404 });
  assert.equal(
    (await call('enter-tenant', { cookie: boss, body: { id: 'pho-test' }, expected: 409 })).data.reason,
    'disabled',
  );
  await call('update-tenant', { cookie: boss, body: { id: 'pho-test', active: true } });

  // --- Operator access and password reset ---
  await call('enter-tenant', { cookie: flagship, body: { id: 'pho-test' }, expected: 401 });
  const entered = await call('enter-tenant', { cookie: boss, body: { id: 'pho-test' } });
  assert.equal(await signedIn(cookieOf(entered.setCookie), 'pho-test'), true);
  assert.equal(await signedIn(cookieOf(entered.setCookie)), false);
  const reset = (await call('reset-tenant-admin', { cookie: boss, body: { id: 'pho-test' } })).data;
  assert.notEqual(reset.adminPassword, created.adminPassword);
  assert.equal(await signedIn(own, 'pho-test'), false, 'a reset signs the shop out');
  assert.equal(await signedIn(flagship), true, 'and only that shop');
  await call('login&tenant=pho-test', { body: { username: 'admin', password: created.adminPassword }, expected: 401 });
  await signIn(reset.adminPassword, 'pho-test');

  // --- Removal ---
  await call('deprovision-tenant', { cookie: boss, body: { id: 'thien-long', confirm: 'thien-long' }, expected: 409 });
  await call('deprovision-tenant', { cookie: boss, body: { id: 'pho-test', confirm: 'pho' }, expected: 400 });
  await call('deprovision-tenant', { cookie: boss, body: { id: 'pho-test', confirm: 'pho-test' } });
  assert.equal((await call('tenants', { cookie: boss })).data.length, 1);
  assert.equal((await call('menu')).data.length, 348);
  assert.equal(await byHost(), 404);

  // --- A menu fits into a shop whose owner has already named a category ---
  const early = (await call('provision-tenant', { cookie: boss, body: { slug: 'frueh', name: 'Früh' }, expected: 201 })).data;
  const owner = await signIn(early.adminPassword, 'frueh');
  await call('admin-categories&tenant=frueh', { cookie: owner, body: { name: 'Desserts' }, expected: 201 });
  assert.equal((await call('seed-menu', { cookie: boss, body: { target: 'frueh' } })).data.items, 348);
  await call('deprovision-tenant', { cookie: boss, body: { id: 'frueh', confirm: 'frueh' } });

  // --- Sign-out and brute force: naming a shop in the URL must not buy extra attempts ---
  // A copy of the cookie is worthless afterwards; other sessions of the same shop stay.
  const phone = await signIn(bootstrap), laptop = await signIn(bootstrap);
  assert.match((await call('logout', { cookie: phone, body: {} })).setCookie, /^tl_admin=;.*Max-Age=0$/);
  assert.deepEqual([await signedIn(phone), await signedIn(laptop)], [false, true]);
  await call('admin-orders', { cookie: phone, expected: 401 });
  await call('logout', { cookie: phone, body: {} });
  await call('logout', { cookie: 'tl_admin=made.up', body: {} });
  // How busy the platform is concerns the operator, not a shop.
  await call('super-metrics', { cookie: laptop, expected: 401 });
  await call('admin-metrics', { cookie: laptop, expected: 401 });
  assert((await call('super-metrics', { cookie: boss })).data.total > 0);
  await call('tenants', { method: 'POST', cookie: boss, body: {}, expected: 405 });
  assert.match((await call('super-logout', { cookie: boss, body: {} })).setCookie, /^tl_super=;.*Max-Age=0$/);
  assert.equal((await call('super-session', { cookie: boss })).data.authenticated, false);
  await call('tenants', { cookie: boss, expected: 401 });
  for (let i = 0; i < 8; i++) await call('super-login', { body: { secret: 'x' }, expected: 401 });
  await call('super-login&tenant=thien-long', { body: { secret: operator }, expected: 429 });
  console.log(JSON.stringify({ check: 'tenants', pass: true }));
} finally {
  await dispose();
}
