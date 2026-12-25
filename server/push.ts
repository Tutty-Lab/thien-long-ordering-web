import { webcrypto } from 'node:crypto';
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { insertOnce, sql } from './db.js';
import { logPushFailure } from './logger.js';
import { DEFAULT_TENANT_ID } from './tenant.js';

// Web Push (RFC 8030, 8291, 8292): a new order reaches the owner's phone even while the page is closed.
// The page hands over the address its browser gave it; the message is encrypted for that browser alone.

const { subtle } = webcrypto;
const DAY = 86_400_000;
const MAX_DEVICES = 10;
/** The page renews its device on every visit; after this long without one the owner's session is over as well. */
const FORGOTTEN = 45 * DAY;

export type Device = { endpoint: string; p256dh: string; auth: string };
export type Message = { title: string; body: string; page: 'orders' | 'reservations' | 'superadmin' };
/** `tenant`: the shop whose phones are called, or null for the operator's own. */
export type News = { tenant: string | null; message: Message; devices?: Device[] };
type Bytes = Uint8Array<ArrayBuffer>;
type Keys = { publicKey: string; privateKey: webcrypto.JsonWebKey };

// Only the browsers' own push services: the address comes from a page, and the server is going to call it.
const SERVICES =
  /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|([\w-]+\.)*push\.apple\.com|([\w-]+\.)+notify\.windows\.com)$/;
const endpoint = z.url().max(1000).refine((value) => {
  const url = new URL(value);
  return url.protocol === 'https:' && !url.port && !url.username && SERVICES.test(url.hostname);
});
export const deviceInput = z.object({
  endpoint,
  p256dh: z.string().regex(/^[\w-]{87}$/), // 65 bytes
  auth: z.string().regex(/^[\w-]{22}$/), // 16 bytes
  /** Switched on just now, so the phone gets a first notice to show that it works. */
  hello: z.boolean().optional(),
});

const bytes = (value: string) => Buffer.from(value, 'base64url');
const ECDH = { name: 'ECDH', namedCurve: 'P-256' };
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' };

async function hkdf(salt: Bytes, secret: ArrayBuffer | Bytes, info: Bytes, length: number) {
  const key = await subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return Buffer.from(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

/** The message as RFC 8291 wants it. `pair` and `salt` are fresh for every message; the test passes the RFC's own. */
export async function encrypt(
  device: Device,
  text: string,
  pair?: webcrypto.CryptoKeyPair,
  salt: Bytes = webcrypto.getRandomValues(new Uint8Array(16)),
) {
  const { publicKey, privateKey } = pair ?? ((await subtle.generateKey(ECDH, true, ['deriveBits'])) as webcrypto.CryptoKeyPair);
  const ours = Buffer.from((await subtle.exportKey('raw', publicKey)) as ArrayBuffer);
  const theirs = bytes(device.p256dh);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: await subtle.importKey('raw', theirs, ECDH, false, []) }, privateKey, 256);
  const secret = await hkdf(bytes(device.auth), shared, Buffer.concat([Buffer.from('WebPush: info\0'), theirs, ours]), 32);
  const key = await subtle.importKey('raw', await hkdf(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12);
  const sealed = await subtle.encrypt({ name: 'AES-GCM', iv }, key, Buffer.concat([Buffer.from(text), Buffer.of(2)]));
  return Buffer.concat([salt, Buffer.of(0, 0, 16, 0, ours.length), ours, Buffer.from(sealed)]);
}

/** Tells the push service who is calling (RFC 8292). */
export async function authorization(target: string, keys: Keys, contact: string, now = Date.now()) {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: new URL(target).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: contact };
  const unsigned = part({ typ: 'JWT', alg: 'ES256' }) + '.' + part(claims);
  const key = await subtle.importKey('jwk', keys.privateKey, ECDSA, false, ['sign']);
  const signature = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, Buffer.from(unsigned));
  return `vapid t=${unsigned}.${Buffer.from(signature).toString('base64url')}, k=${keys.publicKey}`;
}

/** One key pair for the whole platform, made on first use. A new pair would silence every phone, so it is kept. */
async function platformKeys(): Promise<Keys> {
  const read = async () => (await sql`SELECT value FROM app_keys WHERE name='push'`)[0]?.value as string | undefined;
  let stored = await read();
  if (!stored) {
    const pair = (await subtle.generateKey(ECDSA, true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
    const keys: Keys = {
      publicKey: Buffer.from((await subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer).toString('base64url'),
      privateKey: await subtle.exportKey('jwk', pair.privateKey),
    };
    await insertOnce`INSERT INTO app_keys(name,value) VALUES('push',${JSON.stringify(keys)})`;
    stored = (await read())!;
  }
  return JSON.parse(stored);
}

/** Sends every message to its phones and forgets the phones whose browser has given up the address. */
export async function deliver(news: News[]) {
  if (!news.length) return;
  const keys = await platformKeys();
  const [{ domain }] = await sql`SELECT domain FROM tenants WHERE id=${DEFAULT_TENANT_ID}`;
  const contact = 'https://' + (domain || 'example.com');
  await Promise.all(news.map(async ({ tenant, message, devices }) => {
    const phones: Device[] = devices ?? (await sql`SELECT endpoint,p256dh,auth FROM push_devices WHERE tenant_id IS ${tenant}`);
    await Promise.all(phones.map(async (phone) => {
      const host = new URL(phone.endpoint).hostname;
      try {
        const response = await fetch(phone.endpoint, {
          method: 'POST',
          headers: {
            Authorization: await authorization(phone.endpoint, keys, contact),
            'Content-Encoding': 'aes128gcm',
            'Content-Type': 'application/octet-stream',
            TTL: '900',
            Urgency: 'high',
            // A newer notice replaces one the phone has not fetched yet. The operator's are about different shops.
            ...(tenant && { Topic: message.page }),
          },
          body: await encrypt(phone, JSON.stringify(message)),
          redirect: 'manual', // only the push services' own hosts are allowed, so nothing may lead elsewhere
          signal: AbortSignal.timeout(10_000),
        });
        const answer = await response.text();
        if (response.status === 404 || response.status === 410) await sql`DELETE FROM push_devices WHERE endpoint=${phone.endpoint}`;
        else if (!response.ok) logPushFailure({ host, status: response.status, message: answer });
      } catch (error) {
        // Unreachable for now: the next reminder tries again.
        logPushFailure({ host, message: String(error) });
      }
    }));
  }));
}

export const euro = (cents: number) => (cents / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' });
export const at = (value: Date | string, day: boolean) =>
  new Date(value).toLocaleString('vi-VN', {
    timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(day && { weekday: 'short', day: 'numeric', month: 'numeric' }),
  });

/** What the owner's phone says about an order or a booking that has just come in. */
export async function newsOf(kind: 'orders' | 'reservations', id: string): Promise<News[]> {
  if (kind === 'reservations') {
    const [r] = await sql`SELECT tenant_id,party_size,reserved_at FROM reservations WHERE id=${id}`;
    return [{ tenant: r.tenant_id, message: { page: kind, title: `Đặt bàn mới · ${r.party_size} người`, body: at(r.reserved_at, true) + ' · Chạm để xác nhận.' } }];
  }
  const [o] = await sql`SELECT tenant_id,number,status,total_cents,table_number,reservation_id,delivery_fee_cents,requested_at FROM orders WHERE id=${id}`;
  const price = euro(Number(o.total_cents));
  const wanted = o.table_number ? 'Bàn ' + o.table_number : o.requested_at ? (o.reservation_id ? 'Món cho bàn đặt ' : o.delivery_fee_cents !== null ? 'Giao lúc ' : 'Hẹn lấy ') + at(o.requested_at, true) : o.delivery_fee_cents !== null ? 'Giao ngay' : 'Lấy ngay';
  return [{
    tenant: o.tenant_id,
    message: o.status === 'NEW'
      ? { page: kind, title: `Đơn mới #${o.number} · ${price}`, body: wanted + ' · Chạm để nhận đơn.' }
      : { page: kind, title: `Đơn #${o.number} đã vào bếp · ${price}`, body: wanted },
  }];
}

/** The first notice on a phone that has just been switched on. */
export const hello = (device: Device, operator: boolean): News => ({
  tenant: null,
  devices: [device],
  message: operator
    ? { page: 'superadmin', title: 'Đã bật cảnh báo', body: 'Máy này sẽ báo khi có tiệm không ai nhận đơn.' }
    : { page: 'orders', title: 'Đã bật báo đơn', body: 'Máy này sẽ báo khi có đơn mới, cả lúc tắt màn hình.' },
});

/** The phones of a shop (`admin-push`), or the operator's without one (`super-push`). The caller has checked the session. */
export async function push(req: VercelRequest, res: VercelResponse, tenant: string | null): Promise<boolean> {
  if (req.method === 'GET') {
    res.json({ key: (await platformKeys()).publicKey });
  } else if (req.method === 'POST') {
    const parsed = deviceInput.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false });
      return true;
    }
    const { endpoint: address, p256dh, auth } = parsed.data;
    const now = new Date();
    await sql`DELETE FROM push_devices WHERE endpoint=${address} OR seen_at<${new Date(+now - FORGOTTEN)}`;
    await sql`INSERT INTO push_devices(endpoint,tenant_id,p256dh,auth,seen_at) VALUES(${address},${tenant},${p256dh},${auth},${now})`;
    await sql`DELETE FROM push_devices WHERE tenant_id IS ${tenant} AND endpoint NOT IN (SELECT endpoint FROM push_devices WHERE tenant_id IS ${tenant} ORDER BY seen_at DESC LIMIT ${MAX_DEVICES})`;
    res.status(201).json({ ok: true });
  } else if (req.method === 'DELETE') {
    await sql`DELETE FROM push_devices WHERE endpoint=${String(req.body?.endpoint ?? '')} AND tenant_id IS ${tenant}`;
    res.json({ ok: true });
  } else return false;
  return true;
}
