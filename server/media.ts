import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sql, transaction } from './db.js';
import { tenantId } from './tenant.js';
import { normalizeImage, dimensions, thumbnail } from './image.js';
import { ApiError, found, type Route } from './feature-types.js';
import { mediaUrl, mediaUpload, mediaAlt } from './media-contract.js';

export async function linkMedia(kind: string, source: string, ids: string[]) {
  await sql`DELETE FROM media_usage WHERE kind=${kind} AND source_id=${source} AND tenant_id=${tenantId()}`;
  for (const id of [...new Set(ids)].sort()) {
    if (!(await sql`SELECT id FROM media WHERE id=${id} AND tenant_id=${tenantId()} FOR UPDATE`).length)
      throw new ApiError(409, 'Ảnh không còn trong thư viện');
    await sql`INSERT INTO media_usage(media_id,kind,source_id,tenant_id) VALUES(${id},${kind},${source},${tenantId()})`;
  }
}
export const media: Route = async (req, res) => {
  if (req.query.action === 'media') {
    if (req.method !== 'GET') return;
    const id = z.uuid().parse(req.query.id);
    // Ids are unique across shops and an <img> cannot name its shop, so the photo is found by id alone.
    const row = found((await sql`SELECT data FROM media WHERE id=${id}`)[0]);
    res.setHeader('Content-Type', 'image/webp');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.end(
      req.query.size === 'thumb'
        ? await thumbnail(row.data)
        : row.data,
    );
  }
  if (req.method === 'GET') {
    const page = z.coerce.number().int().min(1).max(100000).default(1).parse(req.query.page);
    const q = '%' + z.string().max(200).default('').parse(req.query.q).toLowerCase() + '%';
    const rows =
      await sql`SELECT id,filename,mime,bytes,width,height,alt,created_at FROM media WHERE LOWER(filename) LIKE ${q} AND tenant_id=${tenantId()} ORDER BY created_at DESC,id LIMIT 25 OFFSET ${(page - 1) * 24}`;
    const total = Number(
      (await sql`SELECT COUNT(*) AS total FROM media WHERE LOWER(filename) LIKE ${q} AND tenant_id=${tenantId()}`)[0].total,
    );
    return res.json({
      items: rows
        .slice(0, 24)
        .map((r: { id: string }) => ({ ...r, url: mediaUrl(r.id), urlThumb: mediaUrl(r.id) + '&size=thumb' })),
      more: rows.length > 24,
      total,
      page,
      pages: Math.ceil(total / 24),
    });
  }
  if (req.method === 'POST') {
    const x = mediaUpload.parse(req.body),
      id = randomUUID();
    let image: string;
    try {
      image = await normalizeImage(x.data);
    } catch {
      throw new ApiError(400, 'Chọn PNG, JPEG hoặc WebP tối đa 128 KB sau nén.');
    }
    const data = Buffer.from(image.split(',')[1], 'base64');
    const { width, height } = await dimensions(data);
    await sql`INSERT INTO media(id,filename,mime,bytes,width,height,alt,data,tenant_id) VALUES(${id},${x.filename},'image/webp',${data.length},${width},${height},${JSON.stringify(x.alt)},${data},${tenantId()})`;
    return res.status(201).json({
      id,
      url: mediaUrl(id),
      urlThumb: mediaUrl(id) + '&size=thumb',
      filename: x.filename,
      bytes: data.length,
      mime: 'image/webp',
      width,
      height,
      alt: x.alt,
    });
  }
  if (req.method === 'PATCH') {
    const { id, alt } = mediaAlt.parse(req.body);
    found((await sql`SELECT id FROM media WHERE id=${id} AND tenant_id=${tenantId()}`)[0]);
    await sql`UPDATE media SET alt=${JSON.stringify(alt)} WHERE id=${id} AND tenant_id=${tenantId()}`;
    return res.json({ ok: true });
  }
  if (req.method === 'DELETE') {
    const id = z.uuid().parse(req.query.id);
    await transaction(async () => {
      found((await sql`SELECT id FROM media WHERE id=${id} AND tenant_id=${tenantId()} FOR UPDATE`)[0]);
      const uses = await sql`SELECT kind,source_id FROM media_usage WHERE media_id=${id} AND tenant_id=${tenantId()}`;
      if (uses.length)
        throw new ApiError(
          409,
          'Ảnh đang dùng tại ' +
            uses.map((u: { kind: string; source_id: string }) => u.kind + ' ' + u.source_id).join(', '),
        );
      await sql`DELETE FROM media WHERE id=${id} AND tenant_id=${tenantId()}`;
    });
    return res.json({ ok: true });
  }
};
