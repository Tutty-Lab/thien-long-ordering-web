// The owners' phones and the browsers' push services, for the checks that run the built Worker.
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, createHmac, randomBytes } from 'node:crypto';
import { Response, type V4FetchHandler } from 'miniflare';

/** A phone as its browser sets it up. It opens a message with its own key. */
function phone(name: string) {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  const auth = randomBytes(16);
  const hmac = (key: Buffer, ...parts: Buffer[]) => createHmac('sha256', key).update(Buffer.concat(parts)).digest();
  const expand = (salt: Buffer, secret: Buffer, info: Buffer, length: number) => hmac(hmac(salt, secret), info, Buffer.of(1)).subarray(0, length);
  return {
    device: { endpoint: 'https://web.push.apple.com/' + name, p256dh: keys.getPublicKey('base64url'), auth: auth.toString('base64url') },
    open(message: Buffer) {
      const [salt, sender, sealed] = [message.subarray(0, 16), message.subarray(21, 86), message.subarray(86)];
      const secret = expand(auth, keys.computeSecret(sender), Buffer.concat([Buffer.from('WebPush: info\0'), keys.getPublicKey(), sender]), 32);
      const cipher = createDecipheriv('aes-128-gcm', expand(salt, secret, Buffer.from('Content-Encoding: aes128gcm\0'), 16), expand(salt, secret, Buffer.from('Content-Encoding: nonce\0'), 12));
      cipher.setAuthTag(sealed.subarray(-16));
      const text = Buffer.concat([cipher.update(sealed.subarray(0, -16)), cipher.final()]);
      assert.equal(text.at(-1), 2);
      return JSON.parse(text.subarray(0, -1).toString());
    },
  };
}

export type Notice = { phone: string; title: string; body: string; page: string };
export function pushService(...names: string[]) {
  const phones = new Map(names.map((name) => [name, phone(name)]));
  const notices: Notice[] = [];
  /** Phones whose browser has given up the address. */
  const gone = new Set<string>();
  const internet: V4FetchHandler = async (request) => {
    const name = new URL(request.url).pathname.slice(1);
    assert.match(request.headers.get('authorization') ?? '', /^vapid t=[\w.-]+, k=[\w-]{87}$/);
    assert.equal(request.headers.get('content-encoding'), 'aes128gcm');
    if (gone.has(name)) return new Response(null, { status: 410 });
    notices.push({ phone: name, ...phones.get(name)!.open(Buffer.from(await request.arrayBuffer())) });
    return new Response(null, { status: 201 });
  };
  /** The next `count` notices by phone, and whatever else comes right after them. */
  const settled = async (count: number) => {
    for (let i = 0; i < 100 && notices.length < count; i++) await new Promise((done) => setTimeout(done, 50));
    await new Promise((done) => setTimeout(done, 100));
    return notices.splice(0).sort((a, b) => a.phone.localeCompare(b.phone));
  };
  return { phones, notices, gone, internet, settled };
}
