import { createHash } from 'node:crypto';
import { insertOnce, sql } from './db.js';
import { expiresAt } from './security.js';

// A signed cookie stays good until it runs out, also in a copy of it. One that was signed out is therefore
// remembered until then. Only its hash is kept.
const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');

export async function isSignedOut(token: string) {
  const [row] = await sql`SELECT token FROM signed_out WHERE token=${fingerprint(token)}`;
  return !!row;
}

/** Only for a token that was checked: anybody could fill the table with invented ones. */
export async function signOut(token: string, now = new Date()) {
  await sql`DELETE FROM signed_out WHERE expires_at<${now}`;
  await insertOnce`INSERT INTO signed_out(token,expires_at) VALUES(${fingerprint(token)},${new Date(expiresAt(token))})`;
}
