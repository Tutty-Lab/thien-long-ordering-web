import { sql } from './db.js';
import { tenantId } from './tenant.js';
import { dateRange } from './reservations.js';
import { reportQuery, summarize } from './report-contract.js';
import type { Route } from './feature-types.js';
import { pathBetween } from './visits.js';
export const reports: Route = async ({ method, query }, res) => {
  if (method !== 'GET') return;
  const filter = reportQuery.parse(query);
  const { start, end } = dateRange(filter.from, filter.to);
  const [orders, [r], [f], path] = await Promise.all([
    sql`SELECT created_at,status,total_cents,items FROM orders WHERE created_at>=${start} AND created_at<${end} AND tenant_id=${tenantId()}`,
    sql`SELECT COUNT(*) AS total,COUNT(CASE WHEN status='confirmed' THEN 1 END) AS confirmed FROM reservations WHERE reserved_at>=${start} AND reserved_at<${end} AND tenant_id=${tenantId()}`,
    sql`SELECT COUNT(*) AS unread FROM form_submissions WHERE created_at>=${start} AND created_at<${end} AND status='new' AND tenant_id=${tenantId()}`,
    pathBetween(filter.from, filter.to),
  ]);
  return res.json(
    summarize(
      filter,
      orders,
      { total: Number(r.total), confirmed: Number(r.confirmed) },
      { new: Number(f.unread) },
      path,
    ),
  );
};
