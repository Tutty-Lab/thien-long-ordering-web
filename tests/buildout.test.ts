import { test } from 'node:test';
import assert from 'node:assert/strict';
import { announcementInput, current } from '../server/announcements-contract.js';
import { postInput } from '../server/posts-contract.js';
import { link } from '../server/pages-contract.js';
import { mediaUpload } from '../server/media-contract.js';
import { contactInput } from '../server/forms-contract.js';
test('TL-F26 active interval and TL-F20 allowed links', () => {
  const a = {
    ...announcementInput.parse({
      kind: 'popup',
      content: { title: { de: 'News' } },
      starts_at: '2026-01-01T00:00:00Z',
      ends_at: '2026-01-02T00:00:00Z',
    }),
    id: 'id',
  };
  assert.equal(current(a, Date.parse(a.starts_at!)), true);
  assert.equal(current(a, Date.parse(a.ends_at!)), false);
  assert.equal(current({ ...a, active: false }, Date.parse(a.starts_at!)), false);
  for (const bad of ['javascript:alert(1)', '//other', '/\\other', '/\n/other'])
    assert.equal(link.safeParse(bad).success, false);
  assert.equal(link.safeParse('/kontakt/').success, true);
  assert.equal(link.safeParse('/online-bestellen/').success, true);
});
test('TL-F21 media limits, TL-F22 slug, TL-F23 contact', () => {
  assert.equal(
    mediaUpload.safeParse({ filename: 'test', data: 'data:image/' + 'a'.repeat(175000) }).success,
    false,
  );
  assert.equal(postInput.safeParse({ title: { vi: 'A' }, slug: 'bad slug', body: {} }).success, false);
  assert.equal(contactInput.safeParse({ name: 'Test', message: 'Message' }).success, false);
});
