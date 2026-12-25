import { z } from 'zod';
import type { VercelRequest, VercelResponse } from '../api/index.js';
import { sql } from './db.js';
import { refuse } from './errors.js';
import { berlinDate } from './ordering.js';
import type { RateLimitPolicyName } from './rate-limit-policies.js';
import { tenantId } from './tenant.js';

type Context = { admin: boolean; limit: (policy: RateLimitPolicyName, scope?: string) => Promise<boolean> };

/** How far a guest came on the ordering page. */
const pageStep = z.object({ step: z.enum(['menu', 'basket', 'checkout']) });

/** Only sums per day are kept: nothing says who it was, and nothing is stored on the guest's phone. */
export const countStep = (step: z.infer<typeof pageStep>['step'] | 'order') =>
  sql`INSERT INTO visits(tenant_id,day,step,hits) VALUES(${tenantId()},${berlinDate(new Date())},${step},1)
    ON CONFLICT(tenant_id,day,step) DO UPDATE SET hits=hits+1`;

export async function pathBetween(from: string, to: string) {
  const steps = await sql`SELECT step,SUM(hits) AS hits FROM visits WHERE day>=${from} AND day<=${to} AND tenant_id=${tenantId()} GROUP BY step`;
  const [{ since }] = await sql`SELECT MIN(day) AS since FROM visits WHERE tenant_id=${tenantId()}`;
  const count = (step: string) => Number(steps.find((x: { step: string }) => x.step === step)?.hits ?? 0);
  return { since: since as string | null, menu: count('menu'), basket: count('basket'), checkout: count('checkout'), order: count('order') };
}

export async function visits(req: VercelRequest, res: VercelResponse, { admin, limit }: Context) {
  if (req.query.action !== 'visit' || req.method !== 'POST') return false;
  const parsed = pageStep.safeParse(req.body);
  if (!parsed.success) return refuse(res, 400, 'Invalid step');
  if (!(await limit('visit'))) return true;
  // The owner looking at their own page is not a guest.
  if (!admin) await countStep(parsed.data.step);
  return res.json({ ok: true });
}
