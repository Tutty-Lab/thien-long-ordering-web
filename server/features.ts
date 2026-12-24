import { reservations } from './reservations.js';
import { sql } from './db.js';
import { tenantId } from './tenant.js';
import { pages } from './pages.js';
import { posts } from './posts.js';
import { forms } from './forms.js';
import { reports } from './reports.js';
import { announcements } from './announcements.js';
import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { media } from './media.js';
import { ApiError, type Route } from './feature-types.js';
import { errorBody, typeForStatus } from './errors.js';
const actions: Record<string, Route> = {
  announcements: announcements,
  'admin-announcements': announcements,
  'admin-report': reports,
  contact: forms,
  'admin-forms': forms,
  posts: posts,
  'admin-posts': posts,
  page: pages,
  'admin-page': pages,
  'admin-pages': pages,
  'admin-page-reorder': pages,
  'admin-page-blocks': pages,
  'admin-counts': async (req, res) => {
    if (req.method !== 'GET') return;
    const [counts] =
      await sql`SELECT (SELECT COUNT(*) FROM reservations WHERE status='pending' AND tenant_id=${tenantId()}) AS reservations,(SELECT COUNT(*) FROM form_submissions WHERE status='new' AND tenant_id=${tenantId()}) AS forms`;
    return res.json({ reservations: Number(counts.reservations), forms: Number(counts.forms) });
  },
  reservations: reservations,
  'reservation-availability': reservations,
  'admin-reservations': reservations,
  'admin-reservation-settings': reservations,
  'admin-media': media,
  media,
};
export async function feature(req: VercelRequest, res: VercelResponse) {
  const action = String(req.query.action);
  if (!Object.hasOwn(actions, action)) return false;
  try {
    const result = await actions[action](req, res);
    if (result === undefined && !res.writableEnded) res.status(405).json(errorBody('/request/method-not-allowed', 'Method not allowed'));
  } catch (error) {
    if (error instanceof z.ZodError)
      res.status(400).json(errorBody('/request/invalid', 'Dữ liệu không hợp lệ', { field: error.issues[0]?.path.join('.') }));
    else if (error instanceof ApiError) res.status(error.status).json(errorBody(typeForStatus(error.status), error.message));
    else if (['23505', 'ER_DUP_ENTRY'].includes((error as { code: string }).code))
      res.status(409).json(errorBody('/request/conflict', 'Dữ liệu đã tồn tại'));
    else throw error;
  }
  return true;
}
