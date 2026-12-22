import { createHmac, randomBytes, webcrypto } from 'node:crypto';
import { sql, insertOnce } from './db.js';
import { equal } from './security.js';

type Credential = { salt: string; password_hash: string };

export async function readCredential(): Promise<Credential | undefined> {
  const [row] = await sql`SELECT salt,password_hash FROM admin_credentials WHERE id=1`;
  return row;
}

// Keep the original signing key until the first change, then rotate on every new salt.
export function signingKey(secret: string, record?: Credential) {
  return record ? createHmac('sha256',secret).update('admin-session:'+record.salt).digest('hex') : secret;
}

async function derive(value: string, salt: string, bootstrap: string) {
  // Workers cap PBKDF2 at 100,000 iterations. The server-side pepper stays out of the DB.
  const input = createHmac('sha256', bootstrap).update('admin-password:').update(value).digest();
  const key = await webcrypto.subtle.importKey('raw', input, 'PBKDF2', false, ['deriveBits']);
  const bits = await webcrypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: Buffer.from(salt,'hex'), iterations: 100000
  }, key, 256);
  return Buffer.from(bits).toString('hex');
}

export async function matchesPassword(value: string, bootstrap: string, record?: Credential) {
  if (!record) return equal(value,bootstrap);
  return equal(await derive(value, record.salt, bootstrap), record.password_hash);
}

export async function replacePassword(value: string, bootstrap: string, previous?: Credential) {
  const salt = randomBytes(24).toString('hex');
  const hash = await derive(value,salt,bootstrap);
  // Compare-and-swap prevents concurrent tabs from overwriting a newer change.
  const result = previous
    ? await sql`UPDATE admin_credentials SET salt=${salt},password_hash=${hash} WHERE id=1 AND salt=${previous.salt}`
    : await insertOnce`INSERT INTO admin_credentials(id,salt,password_hash) VALUES(1,${salt},${hash})`;
  return result.affectedRows > 0;
}
