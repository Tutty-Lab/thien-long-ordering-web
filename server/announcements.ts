import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { announcementInput } from './announcements-contract.js';
import { sql, transaction } from './db.js';
import { tenantId } from './tenant.js';
import { found, type Route } from './feature-types.js';
import { linkMedia } from './media.js';
export const announcements: Route = async ({ query: q, body, method }, res) => {
  if (q.action === 'announcements') {
    if (method !== 'GET') return;
    const now = new Date();
    return res.json(
      await sql`SELECT * FROM announcements WHERE active=TRUE AND (starts_at IS NULL OR starts_at<=${now}) AND (ends_at IS NULL OR ends_at>${now}) AND tenant_id=${tenantId()} ORDER BY created_at DESC,id`,
    );
  }
  if (method === 'GET') return res.json(await sql`SELECT * FROM announcements WHERE tenant_id=${tenantId()} ORDER BY created_at DESC,id`);
  if (!['POST', 'DELETE', 'PATCH'].includes(method || '')) return;
  const id = method === 'POST' ? randomUUID() : z.uuid().parse(q.id);
  await transaction(async () => {
    const old =
      method === 'POST' ? null : found((await sql`SELECT * FROM announcements WHERE id=${id} AND tenant_id=${tenantId()} FOR UPDATE`)[0]);
    if (method === 'DELETE') {
      await linkMedia('announcement', id, []);
      await sql`DELETE FROM announcements WHERE id=${id} AND tenant_id=${tenantId()}`;
      return;
    }
    const x = announcementInput.parse({
      ...old,
      starts_at: old?.starts_at?.toISOString() ?? null,
      ends_at: old?.ends_at?.toISOString() ?? null,
      ...body,
    });
    const start = x.starts_at ? new Date(x.starts_at) : null,
      end = x.ends_at ? new Date(x.ends_at) : null,
      content = JSON.stringify(x.content);
    await linkMedia('announcement', id, x.media_id ? [x.media_id] : []);
    if (old)
      await sql`UPDATE announcements SET kind=${x.kind},content=${content},media_id=${x.media_id},active=${x.active},dismissible=${x.dismissible},starts_at=${start},ends_at=${end} WHERE id=${id} AND tenant_id=${tenantId()}`;
    else
      await sql`INSERT INTO announcements(id,kind,content,media_id,active,dismissible,starts_at,ends_at,tenant_id) VALUES(${id},${x.kind},${content},${x.media_id},${x.active},${x.dismissible},${start},${end},${tenantId()})`;
  });
  return res.status(method === 'POST' ? 201 : 200).json({ id });
};
