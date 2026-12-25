// End-to-end check of taking orders: opening rules, pickup times, sold-out dishes, choices, coupons,
// accepting and refusing, the kitchen's own access, the order of the menu and the notices to the owner's
// phone. Runs the built Worker on a throwaway database. Run through `npm run test:worker`.
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { pushService } from './phones.js';
import { client, startWorker, type Options } from './worker-harness.js';

const { phones, settled, internet, gone } = pushService('chu-tiem', 'may-cu', 'tiem-hai');

const operator = randomUUID() + randomUUID();
const { root, dispose } = await startWorker({
  SESSION_SECRET: randomUUID() + randomUUID(),
  ADMIN_PASSWORD: randomUUID(),
  PROVISION_SECRET: operator,
}, internet);

const { request, call, cookieOf } = client(root);

const DAY = 86_400_000;
const berlinDay = (at: number) => new Date(at).toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' });
const today = berlinDay(Date.now());
const tomorrow = new Date(Date.parse(today) + DAY).toISOString().slice(0, 10);

try {
  const boss = cookieOf((await request('super-login', { body: { secret: operator } })).headers);
  const open = async (slug: string) => {
    const { adminPassword } = await call('provision-tenant', { cookie: boss, body: { slug, name: slug }, expected: 201 });
    await call('seed-menu', { cookie: boss, body: { target: slug } });
    return cookieOf((await request('login&tenant=' + slug, { body: { username: 'admin', password: adminPassword } })).headers);
  };
  const owner = await open('bep-mot');
  const other = await open('bep-hai');
  const shop = (action: string, options: Options = {}) => call(action + '&tenant=bep-mot', options);
  const admin = (action: string, options: Options = {}) => shop(action, { cookie: owner, ...options });
  const state = () => shop('restaurant');

  type Group = { id: string; minSelect: number; maxSelect: number; options: { id: string; soldOut?: boolean }[] };
  type Dish = { id: string; name: string; price: number; soldOut?: boolean; optionGroups: Group[] };
  const menu: Dish[] = await shop('menu');
  const plain = menu.find((x) => !x.optionGroups.length && x.price >= 5)!;
  const choice = menu.find((x) => x.optionGroups.some((g) => g.minSelect === 1 && g.options.length >= 2))!;
  const guest = (extra: object = {}) => ({
    key: randomUUID(),
    name: 'Khách',
    phone: '0123456789',
    items: [{ id: plain.id, quantity: 2 }],
    ...extra,
  });
  // Every guest orders from an address of their own; the limits per address are checked at the end.
  let guests = 0;
  const order = (extra: object = {}, expected = 201) =>
    shop('orders', { body: guest(extra), expected, ip: '192.0.2.' + ++guests });

  // --- Switched off, open, paused, on holiday ---
  assert.deepEqual([(await state()).closedReason, (await state()).acceptingNow], ['off', false]);
  assert.equal((await order({}, 409)).reason, 'off');
  const always = Array(7).fill([['00:00', '23:59']]);
  const seated = { mode: 'table', tableNumber: '7', phone: undefined, name: undefined };
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'de']);
  assert.equal((await order(seated, 409)).reason, 'table-off', 'a new shop starts without orders from the table');
  const base = { ...(await admin('admin-settings')), address: 'Teststr. 1', phone: '07321 1', accepting: true, tableOrders: true };
  const save = (extra: object = {}) => admin('admin-settings', { method: 'PUT', body: { ...base, ...extra } });
  await save();
  assert.deepEqual(
    [(await state()).acceptingNow, (await state()).closedReason, (await state()).slug, (await state()).orderAhead],
    [true, null, 'bep-mot', 0],
  );
  const paused = await admin('admin-settings', { method: 'PATCH', body: { pause: 30, message: 'Bếp đang đông' } });
  assert.deepEqual([paused.acceptingNow, paused.closedReason, paused.closedMessage], [false, 'paused', 'Bếp đang đông']);
  assert.ok(Math.abs(Date.parse(paused.opensAt) - Date.now() - 30 * 60_000) < 60_000);
  assert.equal((await order({}, 409)).reason, 'paused');
  await save(); // saving the settings form must not end a pause
  assert.equal((await state()).closedReason, 'paused');
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'resume' } });
  assert.equal((await state()).acceptingNow, true);
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'today' } });
  assert.equal(berlinDay(Date.parse((await state()).opensAt)), tomorrow);
  await admin('admin-settings', { method: 'PATCH', body: { pause: 'resume' } });
  await admin('admin-settings', { method: 'PATCH', body: { pause: 3 }, expected: 400 });
  await admin('admin-settings', { method: 'PATCH', body: { accepting: false } });
  assert.equal((await state()).closedReason, 'off');
  await admin('admin-settings', { method: 'PATCH', body: { accepting: true } });
  await shop('admin-settings', { method: 'PATCH', body: { accepting: false }, cookie: other, expected: 401 });
  await save({ holidays: [{ from: today, to: today }] });
  assert.equal((await state()).closedReason, 'holiday');
  assert.equal(berlinDay(Date.parse((await state()).opensAt)), tomorrow);
  assert.equal((await order({}, 409)).reason, 'holiday');
  await save({ holidays: [{ from: tomorrow, to: today }] }).then(
    () => assert.fail('a holiday that ends before it starts'),
    (error) => assert.match(String(error), /got 400/),
  );

  // --- Pickup at a chosen time, also while closed today ---
  assert.deepEqual((await shop('pickup-times')).days, [], 'nothing to choose before the owner allows it');
  await save({ holidays: [{ from: today, to: today }], orderAhead: 3, acceptSchedule: always });
  const { days } = await shop('pickup-times');
  assert.deepEqual(days.map((d: { date: string }) => d.date)[0], tomorrow);
  assert.equal(days.length, 2);
  const later: string = days[0].times[4];
  const planned = await order({ pickupAt: later });
  assert.equal((await order({ pickupAt: new Date(Date.parse(later) + 60_000).toISOString() }, 409)).reason, 'pickup-time');
  assert.equal((await order({ pickupAt: new Date(Date.now() + 9 * DAY).toISOString() }, 409)).reason, 'pickup-time');
  const atTable = { mode: 'table', tableNumber: '3', pickupAt: later, phone: undefined, name: undefined };
  assert.equal((await order(atTable, 409)).reason, 'holiday', 'a table order is always for now');
  await save({ holidays: [], orderAhead: 3, acceptSchedule: always });
  const asap = await order();
  assert.deepEqual([planned.number, asap.number, asap.status, asap.dueAt], [1, 2, 'NEW', null]);

  // --- Choices and sold-out dishes ---
  const group = choice.optionGroups.find((g) => g.minSelect === 1)!;
  const picked = choice.optionGroups.flatMap((g) => g.options.slice(0, g.minSelect).map((o) => o.id));
  const line = { id: choice.id, quantity: 1, options: picked };
  assert.equal((await order({ items: [{ id: choice.id, quantity: 1 }] }, 400)).reason, 'options');
  await order({ items: [{ ...line, note: 'Không cay' }] });
  const soldOut = async () => (await shop('menu') as Dish[]).filter((x) => x.soldOut).map((x) => x.id);
  const stock = (body: object, expected = 200) => admin('admin-menu', { method: 'PATCH', body, expected });
  await stock({ id: plain.id, available: false });
  assert.deepEqual(await soldOut(), [plain.id], 'a sold-out dish stays on the menu, marked');
  assert.deepEqual([(await order({}, 400)).reason, (await order({}, 400)).item], ['item-unavailable', plain.id]);
  await stock({ id: plain.id, available: false, until: today }, 400);
  await stock({ id: plain.id, available: false, until: tomorrow });
  assert.deepEqual(await soldOut(), [plain.id]);
  await order({ pickupAt: later }); // back in stock by then
  await stock({ id: plain.id, available: true });
  assert.deepEqual(await soldOut(), []);
  await stock({ kind: 'option', id: picked[0], available: false });
  assert.equal((await order({ items: [line] }, 400)).reason, 'options');
  const groups = await admin('admin-option-groups');
  const stored = groups.find((g: Group) => g.id === group.id);
  await admin('admin-option-groups', { method: 'PUT', body: stored });
  const again = (await shop('menu') as Dish[]).find((x) => x.id === choice.id)!;
  assert.equal(again.optionGroups.flatMap((g) => g.options).find((o) => o.id === picked[0])!.soldOut, true, 'editing a group keeps what is sold out');
  for (const o of group.options) await stock({ kind: 'option', id: o.id, available: false });
  assert.ok((await soldOut()).includes(choice.id), 'no choice left for a mandatory group');
  for (const o of group.options) await stock({ kind: 'option', id: o.id, available: true });
  await call('admin-menu&tenant=bep-hai', { cookie: other, method: 'PATCH', body: { kind: 'option', id: picked[0], available: false }, expected: 404 });
  const dish = (await admin('admin-menu')).find((x: Dish) => x.id === plain.id);
  await admin('admin-menu', { method: 'PUT', body: { ...dish, hidden: true } });
  assert.ok(!(await shop('menu') as Dish[]).some((x) => x.id === plain.id), 'a hidden dish is off the menu');
  assert.equal((await order({}, 400)).reason, 'item-unavailable');
  await admin('admin-menu', { method: 'PUT', body: { ...dish, hidden: false } });

  // --- Allergens and additives: nothing is ever guessed, and "not stated" stays apart from "none" ---
  const stated = async (id: string) => (await shop('menu')).find((x: Dish) => x.id === id) as { allergens?: string[]; marks?: string[] };
  const declare = (ids: string[], allergens: string[] | null, expected = 200) => admin('admin-allergens', { method: 'PUT', body: { ids, allergens }, expected });
  const everything = (await shop('menu') as Dish[]).map((x) => x.id);
  assert.ok((await shop('menu')).every((x: object) => !('allergens' in x) && !('marks' in x)), 'a new menu states nothing');
  await declare(everything, ['wheat', 'soy']);
  assert.ok((await shop('menu')).every((x: { allergens?: string[] }) => x.allergens?.join() === 'wheat,soy'), 'all dishes in one go');
  await declare([plain.id], []);
  assert.deepEqual([(await stated(plain.id)).allergens, (await stated(choice.id)).allergens], [[], ['wheat', 'soy']]);
  const marked = (await admin('admin-menu')).find((x: Dish) => x.id === plain.id);
  await admin('admin-menu', { method: 'PUT', body: { ...marked, allergens: ['fish', 'enhancer'], marks: ['halal'] } });
  const { allergens: _, marks: __, ...older } = marked;
  await admin('admin-menu', { method: 'PUT', body: older });
  assert.deepEqual(await stated(plain.id).then((x) => [x.allergens, x.marks]), [['fish', 'enhancer'], ['halal']], 'a page of an older version keeps both');
  await declare([plain.id, 'nowhere'], ['milk'], 404);
  await call('admin-allergens&tenant=bep-hai', { cookie: other, method: 'PUT', body: { ids: [plain.id], allergens: ['milk'] }, expected: 404 });
  await declare([plain.id], ['sugar'], 400);
  await shop('admin-allergens', { method: 'PUT', body: { ids: [plain.id], allergens: [] }, expected: 401 });
  assert.deepEqual((await stated(plain.id)).allergens, ['fish', 'enhancer'], 'a refused request changes nothing');
  await declare(everything, null);
  assert.equal((await stated(plain.id)).allergens, undefined);

  // --- Promotions: codes, single dishes, limits ---
  const base10 = {
    id: 'lunch', name: 'Mittag', description: '', type: 'cart_percent', percent: 10, amount_cents: 0, min_order_cents: 1000,
    dishes: [], categories: [], orderMode: 'any', customer: 'any', oncePerCustomer: false, display: 'always',
    days: [], fromTime: '00:00', toTime: '23:59', startsOn: null, endsOn: null, maxUses: null, coupon: 'mittag10', active: true,
  };
  type Promo = { id: string; used: number; dishes: string[]; categories: string[]; coupon: string };
  const promos = async (): Promise<Promo[]> => admin('admin-promotions');
  const promo = async (id: string) => (await promos()).find((x) => x.id === id)!;
  const add = (extra: object, expected = 201) => admin('admin-promotions', { body: { ...base10, ...extra }, expected });
  const stop = (id: string) => admin('admin-promotions', { method: 'PATCH', body: { id, active: false } });
  const cents = (euros: number) => Math.round(euros * 100);
  const two = cents(plain.price) * 2;
  assert.equal((await state()).coupons, false);
  await add({});
  assert.equal((await state()).coupons, true);
  assert.equal((await promo('lunch')).coupon, 'MITTAG10');
  assert.deepEqual(await shop('promotions'), [], 'a code is not given away');
  const tryCoupon = (code: string, items: object[] = [{ id: plain.id, quantity: 2 }], expected = 200) =>
    shop('coupon', { body: { code, items }, expected });
  assert.equal((await tryCoupon('mittag10')).discountCents, Math.floor(two / 10));
  assert.equal((await tryCoupon('nope', undefined, 400)).reason, 'coupon-invalid');
  assert.equal((await tryCoupon('mittag10', [{ id: 'weg', quantity: 1 }], 400)).reason, 'item-unavailable');
  await admin('admin-promotions', { method: 'PUT', body: { ...base10, min_order_cents: two + 1 } });
  const short = await tryCoupon('mittag10', undefined, 400);
  assert.deepEqual([short.reason, short.minOrderCents], ['coupon-minimum', two + 1]);
  await admin('admin-promotions', { method: 'PUT', body: { ...base10, type: 'item_percent', dishes: [choice.id] } });
  assert.equal((await tryCoupon('mittag10', undefined, 400)).reason, 'coupon-dishes');
  await admin('admin-promotions', { method: 'PUT', body: base10 });
  assert.equal((await order({ coupon: 'nope' }, 400)).reason, 'coupon-invalid');
  const cheap = await order({ coupon: 'mittag10' });
  assert.deepEqual([cents(cheap.discount), cheap.promotion], [Math.floor(two / 10), 'Mittag']);
  assert.equal((await shop('order&id=' + cheap.id)).promotion, 'Mittag');
  assert.equal((await admin('admin-orders')).find((x: { id: string }) => x.id === cheap.id).promotion, 'Mittag');
  // Once per guest: the number counts however it is typed.
  await add({ id: 'once', percent: 50, min_order_cents: 0, oncePerCustomer: true, coupon: '' });
  assert.deepEqual((await shop('promotions')).map((x: Promo) => x.id), ['once']);
  const discounts = [];
  for (const phone of ['0170 1111111', '+49 170 111-1111', '0170 1111112']) discounts.push((await order({ phone })).discount);
  assert.deepEqual(discounts.map((x) => x > 0), [true, false, true]);
  await stop('once');
  // Two of a kind, one of them free. A dish the shop does not have is not stored.
  await add({ id: 'pair', type: 'bogo', percent: 100, min_order_cents: 0, dishes: [plain.id, 'weg'], maxUses: 2, coupon: '' });
  assert.deepEqual((await promo('pair')).dishes, [plain.id]);
  assert.equal((await add({ id: 'gone', type: 'bogo', percent: 100, dishes: ['weg'] }, 400)).reason, 'dishes');
  await add({ id: 'none', type: 'item_percent' }, 400);
  const pair = await order();
  assert.deepEqual([cents(pair.discount), cents(pair.total)], [two / 2, two / 2]);
  assert.equal((await order({ items: [{ id: plain.id, quantity: 1 }] })).discount, 0);
  // The limit counts orders the shop takes: a refused one makes room again.
  const last = await order();
  assert.equal(cents(last.discount), two / 2);
  assert.deepEqual([(await promo('pair')).used, (await shop('promotions')).length], [2, 0]);
  assert.equal((await order()).discount, 0);
  // The guest saw the price with the discount, which has run out: nothing is ordered at the higher one.
  const dearer = await order({ expectedCents: two / 2 }, 409);
  assert.deepEqual([dearer.reason, dearer.totalCents], ['total', two]);
  await admin('admin-orders', { method: 'PATCH', body: { id: last.id, status: 'CANCELLED', reason: 'Heute aus' } });
  assert.equal((await promo('pair')).used, 1);
  const repeat = guest({ expectedCents: two / 2 });
  const sent = await shop('orders', { body: repeat, expected: 201, ip: '192.0.2.251' });
  assert.equal(cents(sent.total), two / 2);
  await admin('admin-orders', { method: 'PATCH', body: { id: last.id, status: 'NEW' } });
  assert.equal((await promo('pair')).used, 3, 'taken up again after all');
  const replay = await shop('orders', { body: { ...repeat, expectedCents: 1 }, ip: '192.0.2.251' });
  assert.equal(replay.id, sent.id, 'sent twice, it stays one order whatever the page shows by then');
  await stop('pair');
  // A whole category, which keeps its promotion under a new name and leaves it when it goes.
  const { category } = (await admin('admin-menu')).find((x: { id: string }) => x.id === plain.id);
  await add({ id: 'cat', type: 'item_percent', percent: 20, min_order_cents: 0, categories: [category], coupon: '' });
  assert.equal(cents((await order()).discount), Math.floor(two / 5));
  await admin('admin-categories', { method: 'PUT', body: { name: category, newName: 'Umbenannt' } });
  assert.deepEqual((await promo('cat')).categories, ['Umbenannt']);
  assert.equal(cents((await order()).discount), Math.floor(two / 5));
  await admin('admin-categories', { method: 'PUT', body: { name: 'Umbenannt', newName: category } });
  await admin('admin-promotions', { method: 'DELETE', body: { id: 'cat' } });
  await admin('admin-promotions', { method: 'DELETE', body: { id: 'cat' }, expected: 404 });
  await shop('admin-promotions', { method: 'DELETE', body: { id: 'pair' }, expected: 401 });

  // --- The owner accepts, changes the time, refuses ---
  type Order = Record<string, any>;
  const orders = async (): Promise<Order[]> => admin('admin-orders');
  const find = async (id: string) => (await orders()).find((x) => x.id === id)!;
  const move = (body: object, expected = 200) => admin('admin-orders', { method: 'PATCH', body, expected });
  const key = (await admin('admin-kitchen', { method: 'POST', body: {} })).key as string;
  const cook = cookieOf((await request('kitchen-login&tenant=bep-mot', { body: { key } })).headers);
  const tickets = async (): Promise<Order[]> => shop('kitchen-orders', { cookie: cook });
  assert.deepEqual(await tickets(), [], 'the kitchen sees nothing the owner has not accepted');
  await move({ id: asap.id, status: 'PREPARING', from: 'NEW', minutes: 25 });
  const accepted = await find(asap.id);
  assert.ok(Math.abs(Date.parse(accepted.due_at) - Date.now() - 25 * 60_000) < 60_000);
  assert.equal((await move({ id: asap.id, status: 'CANCELLED', from: 'NEW' }, 409)).reason, 'stale');
  await move({ id: asap.id, minutes: 40 });
  const seen = await shop('order&id=' + asap.id);
  assert.deepEqual([seen.status, seen.number], ['PREPARING', 2]);
  assert.ok(Math.abs(Date.parse(seen.dueAt) - Date.now() - 40 * 60_000) < 60_000, 'the guest sees the new time');
  await move({ id: planned.id, status: 'PREPARING', from: 'NEW' });
  assert.equal((await find(planned.id)).due_at, later, 'an order for later keeps its time');
  await move({ id: cheap.id, status: 'CANCELLED', from: 'NEW', reason: 'Bếp hết bánh' });
  const refused = await shop('order&id=' + cheap.id);
  assert.deepEqual([refused.status, refused.cancelReason], ['CANCELLED', 'Bếp hết bánh']);
  await move({ status: 'DONE' }, 400);
  await move({ id: randomUUID(), status: 'DONE' }, 404);

  // --- The kitchen: tickets without prices or phone numbers, and only "ready" ---
  const [first, second] = await tickets();
  assert.deepEqual([first.id, second.id], [asap.id, planned.id], 'the next one due comes first');
  assert.deepEqual(first.items, [{ name: plain.name, quantity: 2, options: [], note: '' }]);
  assert.doesNotMatch(JSON.stringify(await tickets()), /phone|cents|0123456789|address/i);
  const poll = await request('kitchen-orders&tenant=bep-mot', { cookie: cook });
  await request('kitchen-orders&tenant=bep-mot', { cookie: cook, etag: poll.headers.get('etag')!, expected: 304 });
  const ready = (body: object, expected = 200, cookie = cook) =>
    shop('kitchen-orders', { cookie, method: 'PATCH', body, expected });
  await ready({ id: asap.id, status: 'READY' });
  assert.equal((await ready({ id: asap.id, status: 'READY' }, 409)).reason, 'stale');
  assert.equal((await shop('order&id=' + asap.id)).status, 'READY');
  await ready({ id: asap.id, status: 'PREPARING' });
  for (const status of ['CANCELLED', 'DONE', 'NEW']) await ready({ id: asap.id, status }, 400);
  await ready({ id: cheap.id, status: 'READY' }, 409);
  await shop('kitchen-orders', { expected: 401 });
  for (const action of ['admin-orders', 'admin-settings', 'admin-report', 'admin-kitchen'])
    await shop(action, { cookie: cook, expected: 401 });
  assert.equal((await admin('kitchen-orders')).length, 2, 'the owner may look into the kitchen');
  await call('kitchen-orders&tenant=bep-hai', { cookie: owner, expected: 401 });
  await call('kitchen-orders&tenant=bep-hai', { cookie: cook.replace('bep-mot', 'bep-hai'), expected: 401 });
  await call('kitchen-login&tenant=bep-hai', { body: { key }, expected: 401 });

  // --- A new link locks the old phones out ---
  const fresh = (await admin('admin-kitchen', { method: 'POST', body: {} })).key;
  assert.notEqual(fresh, key);
  await shop('kitchen-orders', { cookie: cook, expected: 401 });
  assert.equal((await shop('kitchen-session', { cookie: cook })).authenticated, false);
  await shop('kitchen-login', { body: { key: fresh } });
  await admin('admin-kitchen', { method: 'DELETE' });
  await shop('kitchen-login', { body: { key: fresh }, expected: 401 });

  // --- Accepting by itself ---
  await save({ autoAccept: true });
  const auto = await order();
  assert.equal(auto.status, 'PREPARING');
  assert.ok(Math.abs(Date.parse(auto.dueAt) - Date.now() - 20 * 60_000) < 60_000);
  assert.equal((await call('admin-orders&tenant=bep-hai', { cookie: other })).length, 0);

  // --- The menu in the order the owner wants ---
  type Category = { name: string };
  const names = (await admin('admin-categories') as Category[]).map((x) => x.name);
  const arrange = (body: object, expected = 200, cookie = owner) => admin('admin-menu-order', { method: 'PUT', body, expected, cookie });
  const shown = async () => [...new Set((await shop('menu') as (Dish & { category: string })[]).map((x) => x.category))];
  assert.deepEqual(await shown(), names, 'a copied menu keeps its order');
  await arrange({ categories: [...names].reverse() });
  assert.deepEqual(await shown(), [...names].reverse());
  assert.deepEqual((await admin('admin-categories') as Category[]).map((x) => x.name), [...names].reverse());
  const dishesOf = async (category: string) => (await shop('menu') as (Dish & { category: string })[]).filter((x) => x.category === category).map((x) => x.id);
  const first3 = await dishesOf(names[0]);
  await arrange({ category: names[0], items: [...first3].reverse() });
  assert.deepEqual(await dishesOf(names[0]), [...first3].reverse());
  for (const body of [{ categories: names.slice(1) }, { categories: [...names, 'Lạ'] }, { categories: names.map(() => names[0]) }, { category: names[1], items: first3 }])
    await arrange(body, 409);
  await arrange({ categories: [] }, 400);
  await arrange({ categories: names }, 401, other);
  const stored2 = (await admin('admin-menu') as Record<string, any>[]).find((x) => x.id === first3[0])!;
  await admin('admin-menu', { method: 'PUT', body: { ...stored2, category: names[1] } });
  assert.equal((await dishesOf(names[1])).at(-1), first3[0], 'a dish moved to another category goes to its end');
  await admin('admin-menu', { method: 'PUT', body: { ...stored2, name: 'Neu', category: names[1] } });
  await admin('admin-categories', { body: { name: 'Mới' }, expected: 201 });
  assert.equal((await admin('admin-categories') as Category[]).at(-1)!.name, 'Mới');

  // --- Removing dishes, renaming and removing categories ---
  await admin('admin-categories', { method: 'PUT', body: { name: 'Mới', newName: names[0] }, expected: 409 });
  await admin('admin-categories', { method: 'PUT', body: { name: 'Không có', newName: 'Khác' }, expected: 404 });
  await admin('admin-categories', { method: 'PUT', body: { name: 'Mới', newName: 'Tất cả' }, expected: 400 });
  await admin('admin-categories', { method: 'DELETE', body: { name: names[0] }, expected: 409 });
  await admin('admin-categories', { method: 'DELETE', body: { name: 'Mới' } });
  await admin('admin-categories', { method: 'DELETE', body: { name: 'Mới' }, expected: 404 });
  const before = await dishesOf(names[1]);
  const listed = (await admin('admin-categories') as Category[]).map((x) => x.name);
  await admin('admin-categories', { method: 'PUT', body: { name: names[1], newName: 'Umbenannt' } });
  assert.deepEqual(await dishesOf('Umbenannt'), before, 'the dishes move along with their category');
  assert.deepEqual((await admin('admin-categories') as Category[]).map((x) => x.name), listed.map((name) => (name === names[1] ? 'Umbenannt' : name)), 'a renamed category keeps its place');
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] }, expected: 401, cookie: other });
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] } });
  await admin('admin-menu', { method: 'DELETE', body: { id: first3[0] }, expected: 404 });
  assert.deepEqual(await dishesOf('Umbenannt'), before.filter((id) => id !== first3[0]));
  await admin('admin-categories', { method: 'PUT', body: { name: 'Umbenannt', newName: names[1] } });

  // --- Orders from the table and the language of the ordering page ---
  await save({ autoAccept: false, tableOrders: false, language: 'vi' });
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'vi']);
  assert.equal((await order(seated, 409)).reason, 'table-off');
  assert.equal((await admin('admin-settings', { method: 'PATCH', body: { tableOrders: true } })).tableOrders, true);
  assert.deepEqual([(await state()).tableOrders, (await state()).language, (await state()).acceptingNow], [true, 'vi', true], 'one tap changes nothing else');
  await admin('admin-settings', { method: 'PATCH', body: { tableOrders: false } });
  await save({ autoAccept: false, tableOrders: undefined, language: undefined });
  assert.deepEqual([(await state()).tableOrders, (await state()).language], [false, 'vi'], 'an older page keeps both');
  await save({ autoAccept: false });

  // --- The owner's phone hears about orders and bookings, also when the page is closed ---
  const enrol = (name: string, extra: object = {}, expected = 201) => admin('admin-push', { body: { ...phones.get(name)!.device, ...extra }, expected });
  assert.match((await admin('admin-push')).key, /^[\w-]{87}$/);
  await shop('admin-push', { expected: 401 });
  await shop('admin-push', { cookie: other, body: phones.get('chu-tiem')!.device, expected: 401 });
  await enrol('chu-tiem', { endpoint: 'https://example.com/x' }, 400);
  await enrol('chu-tiem', { hello: true });
  assert.deepEqual((await settled(1)).map((x) => [x.phone, x.title]), [['chu-tiem', 'Đã bật báo đơn']]);
  await enrol('may-cu');
  await call('admin-push&tenant=bep-hai', { cookie: other, body: phones.get('tiem-hai')!.device, expected: 201 });
  await order(seated);
  const rung = await settled(2);
  assert.deepEqual(rung.map((x) => [x.phone, x.page]), [['chu-tiem', 'orders'], ['may-cu', 'orders']], 'only this shop’s phones');
  assert.match(rung[0].title, /^Đơn mới #\d+ · \d+,\d\d\s€$/);
  assert.equal(rung[0].body, 'Bàn 7 · Chạm để nhận đơn.');
  gone.add('may-cu');
  await order();
  assert.deepEqual((await settled(1)).map((x) => x.phone), ['chu-tiem']);
  gone.clear();
  await order();
  assert.deepEqual((await settled(1)).map((x) => x.phone), ['chu-tiem'], 'a phone whose browser gave up is forgotten');
  await save({ autoAccept: true });
  await order();
  assert.match((await settled(1))[0].title, /^Đơn #\d+ đã vào bếp/);
  await admin('admin-push', { method: 'DELETE', body: { endpoint: phones.get('chu-tiem')!.device.endpoint } });
  await order();
  assert.deepEqual(await settled(1).then((x) => x.length), 0);

  // --- Customers: put together from the orders, and forgotten when a guest asks for it ---
  await save({ autoAccept: false });
  type Customer = { phone: string; name: string; orders: number; total_cents: number; bookings: number };
  const anna = async (cookie = owner, tenant = 'bep-mot'): Promise<Customer[]> =>
    (await call('admin-customers&tenant=' + tenant, { cookie })).filter((x: Customer) => x.phone.replace(/\D/g, '').endsWith('1512345678'));
  const bought: string[] = [];
  for (const [name, phone] of [['Anna', '0151 234 56 78'], ['Anna Weber', '+49 151 2345678'], ['A. Weber', '0049-151-2345678']])
    bought.push((await order({ name, phone, note: 'Klingel Weber', items: [{ id: plain.id, quantity: 1, note: 'für Anna' }] })).id);
  await admin('admin-orders', { method: 'PATCH', body: { id: bought[1], status: 'CANCELLED', reason: 'busy' } });
  const paid = Math.round(plain.price * 100);
  assert.deepEqual((await anna()).map((x) => [x.name, x.orders, x.total_cents, x.bookings]), [['A. Weber', 2, 2 * paid, 0]]);
  assert.deepEqual(await anna(other, 'bep-hai'), []);
  await shop('admin-customers', { expected: 401 });
  const forget = (expected: number, phone = '01512345678') => admin('admin-customers', { method: 'DELETE', body: { phone }, expected });
  assert.equal((await forget(409)).reason, 'open');
  for (const id of [bought[0], bought[2]]) await admin('admin-orders', { method: 'PATCH', body: { id, status: 'DONE' } });
  await forget(200);
  assert.deepEqual(await anna(), []);
  const kept = (await admin('admin-orders')).filter((x: { id: string }) => bought.includes(x.id));
  assert.deepEqual(kept.map((x: Record<string, unknown>) => [x.customer_name, x.phone, x.note, x.total_cents]), Array(3).fill(['', '', '', paid]));
  assert.deepEqual([kept[0].items[0].quantity, kept[0].items[0].note], [1, undefined]);
  await forget(404);

  // --- Delivered by the shop's own driver: only where it goes, for its fee, and in time for the guest ---
  {
    const cents = Math.round(plain.price * 100);
    const near = { zip: '89518', place: 'Heidenheim', feeCents: 200, minOrderCents: cents * 2, freeFromCents: cents * 4, minutes: 15 };
    const far = { zip: '89520', place: 'Heidenheim', feeCents: 350, minOrderCents: 0, freeFromCents: null, minutes: 30 };
    const to = { mode: 'delivery', street: 'Hauptstr. 7', zip: '89518', extra: '2. OG, Kim', phone: '0170 5550001' };
    const status = async (id: string) => shop('order&id=' + id);
    const owns = async (id: string) => (await admin('admin-orders')).find((x: { id: string }) => x.id === id);
    const move = (id: string, change: object, expected = 200) => admin('admin-orders', { method: 'PATCH', body: { id, ...change }, expected });
    // Saved the way a page does that has never heard of deliveries.
    const { delivery: _off, deliveryAreas: _none, ...older } = base;
    const keep = (extra: object = {}) =>
      admin('admin-settings', { method: 'PUT', body: { ...older, autoAccept: false, orderAhead: 3, acceptSchedule: always, ...extra } });
    await keep();
    assert.deepEqual([(await state()).delivery, (await state()).deliveryOff], [[], false], 'a shop has to ask for it');
    assert.equal((await order(to, 409)).reason, 'delivery-off');
    const settings = await admin('admin-settings');
    await admin('admin-settings', { method: 'PUT', body: { ...settings, deliveryAreas: [near, near] }, expected: 400 });
    await keep({ deliveryAreas: [near, far] });
    assert.deepEqual([(await state()).delivery, (await state()).deliveryOff], [[], true], 'named, but not switched on');
    assert.deepEqual((await admin('admin-settings', { method: 'PATCH', body: { delivery: true } })).delivery, [near, far]);
    await keep();
    assert.deepEqual((await state()).delivery, [near, far], 'saving something else keeps it');

    assert.equal((await order({ ...to, zip: '10115' }, 409)).reason, 'delivery-area');
    for (const wrong of [{ street: 'Hauptstr.' }, { street: 'Hauptstr. 7\nx' }, { zip: '8951' }, { phone: undefined }]) await order({ ...to, ...wrong }, 400);
    const small = await order({ ...to, items: [{ id: plain.id, quantity: 1 }] }, 409);
    assert.deepEqual([small.reason, small.minOrderCents], ['delivery-minimum', cents * 2]);
    const changed = await order({ ...to, expectedCents: cents * 2 }, 409);
    assert.deepEqual([changed.reason, changed.totalCents], ['total', cents * 2 + 200], 'the fee is never a surprise');

    const first = await order({ ...to, expectedCents: cents * 2 + 200 });
    assert.equal(Math.round(first.total * 100), cents * 2 + 200);
    assert.equal(Math.round((await order({ ...to, items: [{ id: plain.id, quantity: 4 }] })).total * 100), cents * 4, 'free from here on');
    const seen = await owns(first.id);
    assert.deepEqual([seen.address, seen.delivery_fee_cents, seen.delivery_minutes], ['Hauptstr. 7\n89518 Heidenheim\n2. OG, Kim', 200, 15]);
    assert.doesNotMatch(JSON.stringify(await status(first.id)), /Hauptstr|0170/, 'the address stays with the shop');
    await move(first.id, { left: true }, 409); // nobody has cooked it yet
    await move(first.id, { status: 'PREPARING', minutes: 20 });
    const [bon] = (await admin('kitchen-orders')).filter((x: { id: string }) => x.id === first.id);
    assert.equal(bon.delivery, true);
    assert.doesNotMatch(JSON.stringify(bon), /Hauptstr|0170/);
    await move(first.id, { left: true, from: 'PREPARING' });
    const away = await status(first.id);
    assert.deepEqual([away.status, away.deliveryFeeCents, away.deliveryMinutes, !!away.leftAt], ['READY', 200, 15, true]);
    assert(!(await admin('kitchen-orders')).some((x: { id: string }) => x.id === first.id), 'gone from the kitchen');
    await move(first.id, { status: 'PREPARING' });
    assert.equal((await status(first.id)).leftAt, null, 'the driver came back');
    await move(first.id, { left: true });
    await move(first.id, { status: 'DONE' });
    await move((await order()).id, { left: true }, 409); // nobody drives to a guest who comes along

    // A time the guest wants: the driver's way is part of it, and the kitchen is done that much earlier.
    const times = async (zip = '') => (await shop('pickup-times' + zip)).days.at(-1).times as string[];
    const [own, near1, far1] = [await times(), await times('&zip=89518'), await times('&zip=89520')];
    assert.deepEqual([near1[0], far1[0]].map((x) => Date.parse(x) - Date.parse(own[0])), [15 * 60_000, 30 * 60_000]);
    assert.deepEqual((await shop('pickup-times&zip=10115')).days, []);
    assert.equal((await order({ ...to, zip: '89520', pickupAt: near1[0] }, 409)).reason, 'pickup-time');
    const later = await order({ ...to, zip: '89520', extra: '', pickupAt: far1[0] });
    await move(later.id, { status: 'PREPARING' });
    assert.equal(Date.parse((await status(later.id)).dueAt), Date.parse(far1[0]) - 30 * 60_000);
    await keep({ autoAccept: true });
    const auto = await order({ ...to, zip: '89520', pickupAt: far1[1] });
    assert.deepEqual([auto.status, Date.parse(auto.dueAt)], ['PREPARING', Date.parse(far1[1]) - 30 * 60_000]);
    await keep();
    await admin('admin-settings', { method: 'PATCH', body: { delivery: false } });
    assert.equal((await order(to, 409)).reason, 'delivery-off');
    assert.deepEqual((await admin('admin-settings')).deliveryAreas, [near, far], 'a day without a driver forgets nothing');
    for (const { id, status: now } of await admin('admin-orders')) if (['NEW', 'PREPARING', 'READY'].includes(now)) await move(id, { status: 'DONE' });
  }

  // --- A table with its dishes: ordered with the booking, cooked when it is confirmed, dropped when it is called off ---
  {
    const tables = await admin('admin-reservation-settings');
    const seats = (preorder: boolean) => admin('admin-reservation-settings', { method: 'PUT', body: { ...tables, reservations_enabled: true, schedule: always, preorder } });
    assert.equal(tables.preorder, false, 'a shop has to ask for it');
    await seats(false);
    const evening = async () => shop('reservation-availability&date=' + tomorrow);
    assert.equal((await evening()).preorder, false);
    const slot: string = (await evening()).slots.at(-1).at;
    const book = async (phone: string) => (await shop('reservations', { body: { key: randomUUID(), reserved_at: slot, name: 'Familie Kim', phone, party_size: 5 }, expected: 201, ip: '192.0.2.200' })).id as string;
    const table = await book('0170 7654321');
    const forTable = (booking: string, extra: object = {}, expected = 201) => order({ mode: 'booking', booking, name: undefined, phone: undefined, ...extra }, expected);
    assert.equal((await forTable(table, {}, 409)).reason, 'booking');
    await seats(true);
    assert.equal((await evening()).preorder, true);
    assert.equal((await forTable(randomUUID(), {}, 409)).reason, 'booking');
    const dishes = await forTable(table, { note: 'Kinderstuhl' });
    await shop('orders', { body: { key: randomUUID(), mode: 'booking', booking: table, name: 'Fremd', items: [{ id: plain.id, quantity: 1 }] }, expected: 400 });
    assert.deepEqual([dishes.status, (await shop('order&id=' + dishes.id)).guests, (await shop('order&id=' + dishes.id)).requestedAt], ['NEW', 5, slot]);
    const seen = async (id: string) => (await admin('admin-orders')).find((x: { id: string }) => x.id === id);
    assert.deepEqual([(await seen(dishes.id)).customer_name, (await seen(dishes.id)).phone, (await seen(dishes.id)).guests], ['Familie Kim', '0170 7654321', 5]);
    const booked = async (id: string) => (await admin(`admin-reservations&from=${tomorrow}&to=${tomorrow}`)).find((x: { id: string }) => x.id === id);
    assert.deepEqual((await booked(table)).orders.map((x: Record<string, any>) => [x.note, x.items[0].quantity, x.status]), [['Kinderstuhl', 2, 'NEW']]);
    const answer = (id: string, status: string) => admin('admin-reservations&id=' + id, { method: 'PATCH', body: { status } });
    const stand = async (id: string) => { const { status, due_at, cancel_reason } = await seen(id); return [status, due_at, cancel_reason]; };
    await answer(table, 'confirmed');
    assert.deepEqual(await stand(dishes.id), ['PREPARING', slot, '']);
    await answer(table, 'cancelled');
    assert.deepEqual(await stand(dishes.id), ['CANCELLED', slot, 'booking']);
    assert.equal((await forTable(table, {}, 409)).reason, 'booking');
    await answer(table, 'confirmed');
    assert.deepEqual(await stand(dishes.id), ['PREPARING', slot, '']);
    // The other way round: whoever accepts the dishes has said yes to the table.
    const second = await book('0170 7654322');
    const theirs = await forTable(second);
    await admin('admin-orders', { method: 'PATCH', body: { id: theirs.id, status: 'CANCELLED', reason: 'sold-out' } });
    assert.equal((await booked(second)).status, 'pending');
    const again = await forTable(second);
    await admin('admin-orders', { method: 'PATCH', body: { id: again.id, status: 'PREPARING' } });
    assert.deepEqual([(await booked(second)).status, (await booked(second)).orders.length], ['confirmed', 1]);
    await answer(second, 'cancelled');
    await answer(second, 'confirmed');
    assert.deepEqual([(await stand(theirs.id))[2], (await stand(again.id))[0]], ['sold-out', 'PREPARING'], 'a refused order stays refused');
    // Accepted by itself, but only for a table that is confirmed.
    await save({ autoAccept: true, orderAhead: 3, acceptSchedule: always });
    const third = await book('0170 7654323');
    assert.equal((await forTable(third)).status, 'NEW');
    assert.equal((await forTable(second)).status, 'PREPARING');
    await admin('admin-settings', { method: 'PATCH', body: { pause: 30 } });
    assert.equal((await forTable(second)).status, 'PREPARING', 'a pause is about now, not about tomorrow');
    await admin('admin-settings', { method: 'PATCH', body: { pause: 'resume' } });
    await admin('admin-settings', { method: 'PATCH', body: { accepting: false } });
    assert.deepEqual([(await forTable(second, {}, 409)).reason, (await evening()).preorder], ['off', false]);
    await save({ autoAccept: false });
  }

  // --- How far guests come on the ordering page: sums per day, without the owner's own look and without another shop's ---
  const path = async (cookie = owner, tenant = 'bep-mot') =>
    (await call(`admin-report&from=${today}&to=${tomorrow}&tenant=${tenant}`, { cookie })).path;
  const counted = async () => { const { menu, basket, checkout, order: placed } = await path(); return [menu, basket, checkout, placed]; };
  const [, , , placed] = await counted();
  assert.ok(placed > 10, 'every order so far is counted');
  const see = (step: string, options: Options = {}) => shop('visit', { body: { step }, ...options });
  for (const step of ['menu', 'menu', 'basket', 'checkout']) await see(step);
  await see('menu', { cookie: owner });
  await see('order', { expected: 400 });
  const same = guest();
  for (const expected of [201, 200]) await shop('orders', { body: same, expected, ip: '203.0.113.50' });
  assert.deepEqual(await counted(), [2, 1, 1, placed + 1], 'an order sent twice is one order');
  assert.deepEqual([(await path()).since, (await path(other, 'bep-hai')).since], [today, null]);

  // --- What a phone puts on its home screen ---
  const app = async (name: string) => shop('manifest&app=' + name);
  assert.deepEqual([(await app('admin')).start_url, (await app('kitchen')).start_url, (await app('order')).start_url], ['/admin?tenant=bep-mot', '/bep?tenant=bep-mot', '/?tenant=bep-mot']);
  assert.equal((await call('manifest&app=admin')).start_url, '/admin');
  assert.deepEqual([(await call('manifest&app=superadmin')).start_url, (await app('kitchen')).short_name, (await app('admin')).short_name], ['/superadmin', 'Bếp', 'bep-mot']);

  // --- One address: ten pickup orders in five minutes, but a whole dining room of table orders ---
  const from = (ip: string, extra: object, expected: number) => shop('orders', { body: guest(extra), expected, ip });
  for (let i = 0; i < 10; i++) await from('198.51.100.1', {}, 201);
  await from('198.51.100.1', {}, 429);
  const table = { mode: 'table', name: undefined, phone: undefined };
  for (let i = 1; i <= 15; i++) await from('198.51.100.1', { ...table, tableNumber: String(i) }, 201);
  console.log(JSON.stringify({ check: 'ordering', pass: true }));
} finally {
  await dispose();
}
