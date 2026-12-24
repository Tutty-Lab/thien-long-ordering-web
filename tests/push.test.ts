import { test } from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { authorization, deviceInput, encrypt } from '../server/push.js';

const { subtle } = webcrypto;
const bytes = (value: string) => Buffer.from(value, 'base64url');
const EC = (name: string) => ({ name, namedCurve: 'P-256' });

test('encrypt gives the example message of RFC 8291, section 5', async () => {
  const phone = {
    endpoint: '',
    p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
    auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  };
  const sender = 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8';
  const point = { kty: 'EC', crv: 'P-256', x: bytes(sender).subarray(1, 33).toString('base64url'), y: bytes(sender).subarray(33).toString('base64url') };
  const pair = {
    publicKey: await subtle.importKey('jwk', point, EC('ECDH'), true, []),
    privateKey: await subtle.importKey('jwk', { ...point, d: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw' }, EC('ECDH'), false, ['deriveBits']),
  };
  const sealed = await encrypt(phone, 'When I grow up, I want to be a watermelon', pair, bytes('DGv6ra1nlYgDCS1FRnbzlw'));
  assert.equal(
    sealed.toString('base64url'),
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A' +
      '_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
  );
});

test('authorization is a token the push service can check with the key beside it', async () => {
  const pair = (await subtle.generateKey(EC('ECDSA'), true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
  const publicKey = Buffer.from(await subtle.exportKey('raw', pair.publicKey)).toString('base64url');
  const now = Date.parse('2026-12-24T12:00:00Z');
  const header = await authorization('https://web.push.apple.com/abc?x=1', { publicKey, privateKey: await subtle.exportKey('jwk', pair.privateKey) }, 'https://tiem.example', now);
  const [, head, claims, signature, key] = header.match(/^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/)!;
  assert.equal(key, publicKey);
  assert.deepEqual(JSON.parse(bytes(head).toString()), { typ: 'JWT', alg: 'ES256' });
  assert.deepEqual(JSON.parse(bytes(claims).toString()), { aud: 'https://web.push.apple.com', exp: now / 1000 + 12 * 3600, sub: 'https://tiem.example' });
  assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, bytes(signature), Buffer.from(head + '.' + claims)));
});

test('only the browsers’ own push services are called', () => {
  const accepts = (endpoint: string) => deviceInput.safeParse({ endpoint, p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) }).success;
  for (const url of [
    'https://fcm.googleapis.com/fcm/send/abc:def',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
    'https://wns2-db5p.notify.windows.com/w/?token=abc',
  ])
    assert.ok(accepts(url), url);
  for (const url of [
    'http://fcm.googleapis.com/x',
    'https://fcm.googleapis.com:8443/x',
    'https://fcm.googleapis.com@evil.example/x',
    'https://user@fcm.googleapis.com/x',
    'https://fcm.googleapis.com.evil.example/x',
    'https://evil-push.apple.com.example/x',
    'https://notpush.apple.com/x',
    'https://notify.windows.com/x',
    'https://127.0.0.1/x',
    'https://localhost/x',
  ])
    assert.ok(!accepts(url), url);
});
