import { test } from 'node:test';
import assert from 'node:assert/strict';
import { visitorOf } from '../server/rate-limit-policies.js';
import { isSharedHost, normalizeHost, sanitizeTenantRef } from '../server/tenant.js';
import { parseDomain, provisionInput } from '../server/tenants.js';

test('only the shared hosts stand for the flagship', () => {
  for (const host of ['thien-long.de', 'admin.thien-long.de', 'www.thienlongparadies.de', 'thien-long.pages.dev', 'a1b2c3.thien-long.pages.dev', 'localhost:5174', '127.0.0.1:8787', '[::1]:5174'])
    assert.equal(isSharedHost(normalizeHost(host)), true, host);
  for (const host of ['pho.example', 'www.pho.example', 'mythien-long.de', 'thien-long.de.example', 'pages.dev.example'])
    assert.equal(isSharedHost(normalizeHost(host)), false, host);
  assert.equal(normalizeHost('WWW.Pho.Example.:443'), 'pho.example');
  assert.equal(parseDomain('https://www.Pho.Example/menu'), 'pho.example');
});

test('a name no shop can have is an unknown shop, not a missing one', () => {
  assert.deepEqual([undefined, '', 'pho-viet', 't0000000-0000-4000-8000-000000000001'].map(sanitizeTenantRef), ['', '', 'pho-viet', 't0000000-0000-4000-8000-000000000001']);
  assert.deepEqual(['phö', ' ', '/', 'a b', 'x'.repeat(65)].map(sanitizeTenantRef), ['-', '-', '-', '-', '-']);
  const slug = (value: string) => provisionInput.safeParse({ slug: value, name: 'Phở' }).success;
  assert.deepEqual(['pho-viet', 'admin', '-', 't0000000-0000-4000-8000-000000000001'].map(slug), [true, false, false, false]);
});

test('limits count an IPv6 line once and every IPv4 address', () => {
  const line = ['2001:db8:1:2::1', '2001:db8:1:2:ffff:1:2:3', '2001:0DB8:0001:0002::9'].map(visitorOf);
  assert.deepEqual([...new Set(line)], ['2001:db8:1:2']);
  assert.notEqual(visitorOf('2001:db8:1:3::1'), line[0]);
  assert.deepEqual(['203.0.113.7', '::ffff:203.0.113.7', 'unknown', '::1'].map(visitorOf), ['203.0.113.7', '203.0.113.7', 'unknown', '0:0:0:0']);
});
