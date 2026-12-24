import { createHmac, randomBytes, webcrypto } from 'node:crypto';
import { sql, insertOnce } from './db.js';
import { DEFAULT_TENANT_ID, tenantId, type Tenant } from './tenant.js';
import { equal } from './security.js';

type Credential = { salt: string; password_hash: string };

export async function readCredential(): Promise<Credential | undefined> {
  const [row] = await sql`SELECT salt,password_hash FROM admin_credentials WHERE tenant_id=${tenantId()}`;
  return row;
}

// Each shop's admin session lives in its own cookie, so one browser can be signed in to several shops on
// a shared host. The flagship keeps the original name, so its existing sessions survive.
export function adminCookieName(tenant: Tenant) {
  return tenant.id === DEFAULT_TENANT_ID ? 'tl_admin' : 'tl_admin_' + tenant.slug;
}

// Signing key for the current tenant's admin session. It rotates on every new salt. Without a stored
// credential the flagship keeps the original key (its sessions predate per-tenant admin), while every
// other shop gets a key of its own: a cookie minted for one shop must never open another.
export function signingKey(secret: string, record?: Credential) {
  const scoped = (scope: string) => createHmac('sha256', secret).update('admin-session:' + scope).digest('hex');
  if (record) return scoped(record.salt);
  return tenantId() === DEFAULT_TENANT_ID ? secret : scoped('tenant:' + tenantId());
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

// Derive a fresh {salt, hash} for a password, for provisioning a tenant's initial admin credential
// outside any tenant ALS scope — the caller inserts it against an explicit tenant_id.
export async function deriveCredential(value: string, bootstrap: string): Promise<{ salt: string; hash: string }> {
  const salt = randomBytes(24).toString('hex');
  const hash = await derive(value, salt, bootstrap);
  return { salt, hash };
}

// The env bootstrap password belongs to the flagship only. Any other shop without a stored credential
// fails closed until the operator issues one (reset-tenant-admin).
export async function matchesPassword(value: string, bootstrap: string, record?: Credential) {
  if (!record) return tenantId() === DEFAULT_TENANT_ID && equal(value,bootstrap);
  return equal(await derive(value, record.salt, bootstrap), record.password_hash);
}

export async function replacePassword(value: string, bootstrap: string, previous?: Credential) {
  const salt = randomBytes(24).toString('hex');
  const hash = await derive(value,salt,bootstrap);
  // Compare-and-swap prevents concurrent tabs from overwriting a newer change.
  const result = previous
    ? await sql`UPDATE admin_credentials SET salt=${salt},password_hash=${hash} WHERE tenant_id=${tenantId()} AND salt=${previous.salt}`
    : await insertOnce`INSERT INTO admin_credentials(tenant_id,salt,password_hash) VALUES(${tenantId()},${salt},${hash})`;
  if (!result.affectedRows) return false;
  // Everybody is signed out now, so nobody's phone is told about orders until it signs in again.
  await sql`DELETE FROM push_devices WHERE tenant_id=${tenantId()}`;
  return true;
}
