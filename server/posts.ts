import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { transaction, sql } from './db.js';
import { tenantId } from './tenant.js';
import { found, type Route } from './feature-types.js';
import { linkMedia } from './media.js';
import { postInput, postSlug } from './posts-contract.js';
export const posts: Route = async ({ method, query: q, body }, res) => {
  if (q.action === 'posts') {
    if (method !== 'GET') return;
    const now = new Date();
    if (q.slug) {
      const slug = postSlug.parse(q.slug);
      return res.json(
        found(
          (await sql`SELECT * FROM posts WHERE slug=${slug} AND status='published' AND published_at<=${now} AND tenant_id=${tenantId()}`)[0],
        ),
      );
    }
    const page = z.coerce.number().int().min(1).max(10000).default(1).parse(q.page);
    return res.json(
      await sql`SELECT * FROM posts WHERE status='published' AND published_at<=${now} AND tenant_id=${tenantId()} ORDER BY published_at DESC,id LIMIT 20 OFFSET ${(page - 1) * 20}`,
    );
  }
  if (method === 'GET') return res.json(await sql`SELECT * FROM posts WHERE tenant_id=${tenantId()} ORDER BY updated_at DESC,id`);
  if (!['POST', 'PATCH', 'DELETE'].includes(method || '')) return;
  const id = method === 'POST' ? randomUUID() : z.uuid().parse(q.id ?? body.id);
  await transaction(async () => {
    const old = method === 'POST' ? null : found((await sql`SELECT * FROM posts WHERE id=${id} AND tenant_id=${tenantId()} FOR UPDATE`)[0]);
    if (method === 'DELETE') {
      await linkMedia('post', id, []);
      await sql`DELETE FROM posts WHERE id=${id} AND tenant_id=${tenantId()}`;
      return;
    }
    const p = postInput.parse({ ...old, published_at: old?.published_at?.toISOString() ?? null, ...body });
    const date = p.published_at
      ? new Date(p.published_at)
      : p.status === 'published'
        ? new Date(Math.floor(Date.now() / 1000) * 1000)
        : null;
    const [title, excerpt, content, seo, description] = [
      p.title,
      p.excerpt,
      p.body,
      p.seo_title,
      p.seo_description,
    ].map((x) => JSON.stringify(x));
    await linkMedia('post', id, p.cover_media_id ? [p.cover_media_id] : []);
    if (old)
      await sql`UPDATE posts SET slug=${p.slug},title=${title},excerpt=${excerpt},body=${content},cover_media_id=${p.cover_media_id},status=${p.status},seo_title=${seo},seo_description=${description},published_at=${date},updated_at=CURRENT_TIMESTAMP WHERE id=${id} AND tenant_id=${tenantId()}`;
    else
      await sql`INSERT INTO posts(id,slug,title,excerpt,body,cover_media_id,status,seo_title,seo_description,published_at,tenant_id) VALUES(${id},${p.slug},${title},${excerpt},${content},${p.cover_media_id},${p.status},${seo},${description},${date},${tenantId()})`;
  });
  return res.status(method === 'POST' ? 201 : 200).json({ id });
};
