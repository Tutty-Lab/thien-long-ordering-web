import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { contactInput, formState } from './forms-contract.js';
import { sql } from './db.js';
import { tenantId } from './tenant.js';
import { found, type Route } from './feature-types.js';

export const forms: Route = async ({ method, query: q, body }, res) => {
  if (q.action === 'contact') {
    if (method !== 'POST') return;
    const x = contactInput.parse(body);
    await sql`INSERT INTO form_submissions(id,name,email,phone,message,meta,tenant_id) VALUES(${randomUUID()},${x.name},${x.email ?? null},${x.phone ?? null},${x.message},${JSON.stringify(x.meta ?? {})},${tenantId()})`;
    return res.status(201).json({ ok: true });
  }
  if (method === 'GET') {
    const state = formState.optional().parse(q.status);
    if (q.page) {
      const offset = (z.coerce.number().int().min(1).max(100000).parse(q.page) - 1) * 30;
      return res.json(
        state
          ? await sql`SELECT * FROM form_submissions WHERE status=${state} AND tenant_id=${tenantId()} ORDER BY created_at DESC,id LIMIT 30 OFFSET ${offset}`
          : await sql`SELECT * FROM form_submissions WHERE tenant_id=${tenantId()} ORDER BY created_at DESC,id LIMIT 30 OFFSET ${offset}`,
      );
    }
    if (state)
      return res.json(await sql`SELECT * FROM form_submissions WHERE status=${state} AND tenant_id=${tenantId()} ORDER BY created_at DESC`);
    return res.json(await sql`SELECT * FROM form_submissions WHERE tenant_id=${tenantId()} ORDER BY created_at DESC`);
  }
  if (method === 'PATCH') {
    const status = formState.parse(body.status),
      id = z.uuid().parse(body.id ?? q.id);
    found((await sql`SELECT id FROM form_submissions WHERE id=${id} AND tenant_id=${tenantId()}`)[0]);
    await sql`UPDATE form_submissions SET status=${status} WHERE id=${id} AND tenant_id=${tenantId()}`;
    return res.json({ ok: true });
  }
  if (method === 'DELETE') {
    const { affectedRows } = await sql`DELETE FROM form_submissions WHERE id=${z.uuid().parse(body.id)} AND tenant_id=${tenantId()}`;
    found(affectedRows || undefined);
    return res.json({ ok: true });
  }
};
