import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { contactInput, formState } from './forms-contract.js';
import { sql } from './db.js';
import { found, type Route } from './feature-types.js';

export const forms: Route = async ({ method, query: q, body }, res) => {
  if (q.action === 'contact') {
    if (method !== 'POST') return;
    const x = contactInput.parse(body);
    await sql`INSERT INTO form_submissions(id,name,email,phone,message,meta) VALUES(${randomUUID()},${x.name},${x.email ?? null},${x.phone ?? null},${x.message},${JSON.stringify(x.meta ?? {})})`;
    return res.status(201).json({ ok: true });
  }
  if (method === 'GET') {
    const state = formState.optional().parse(q.status);
    if (q.page) {
      const offset = (z.coerce.number().int().min(1).max(100000).parse(q.page) - 1) * 30;
      return res.json(
        state
          ? await sql`SELECT * FROM form_submissions WHERE status=${state} ORDER BY created_at DESC,id LIMIT 30 OFFSET ${offset}`
          : await sql`SELECT * FROM form_submissions ORDER BY created_at DESC,id LIMIT 30 OFFSET ${offset}`,
      );
    }
    if (state)
      return res.json(await sql`SELECT * FROM form_submissions WHERE status=${state} ORDER BY created_at DESC`);
    return res.json(await sql`SELECT * FROM form_submissions ORDER BY created_at DESC`);
  }
  if (method === 'PATCH') {
    const status = formState.parse(body.status),
      id = z.uuid().parse(body.id ?? q.id);
    found((await sql`SELECT id FROM form_submissions WHERE id=${id}`)[0]);
    await sql`UPDATE form_submissions SET status=${status} WHERE id=${id}`;
    return res.json({ ok: true });
  }
};
