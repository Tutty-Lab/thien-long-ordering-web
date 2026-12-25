import { randomUUID, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { sql, insertOnce, transaction } from './db.js';
import { deriveCredential } from './admin-password.js';
import { mediaUrl } from './media-contract.js';
import { closedReason } from './ordering.js';
import { berlinDayRangeUtc } from './promotions.js';
import { toShop } from './shop.js';
import { DEFAULT_TENANT_ID, isSharedHost, normalizeHost, type Tenant } from './tenant.js';

// What an operator types as a domain ("https://www.Pho-Viet.de/menu") reduced to the bare host the
// resolver compares with. URL parsing also turns an umlaut domain into its punycode form, which is what
// browsers send as Host. '' means "no domain" (null); undefined means "not a domain".
export function parseDomain(value: string): string | null | undefined {
  const raw = value.trim();
  if (!raw) return null;
  let host: string;
  try {
    host = normalizeHost(new URL(/^[a-z]+:\/\//i.test(raw) ? raw : 'http://' + raw).hostname);
  } catch {
    return undefined;
  }
  return /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/.test(host) ? host : undefined;
}
const domainField = z
  .string()
  .max(255)
  .transform((value, ctx) => {
    const domain = parseDomain(value);
    if (domain !== undefined) return domain;
    ctx.addIssue({ code: 'custom', message: 'invalid domain' });
    return z.NEVER;
  });

// Labels normalizeHost strips or that name the platform itself, so no shop may claim them.
const RESERVED_SLUGS = ['admin', 'shop', 'www', 'api', 'superadmin'];
// Shops are found by slug or id, so a slug must not look like an id.
const ID = /^[0-9a-z]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// Operator-facing input to stand up a new shop. `slug` is the stable public handle the tenant resolver
// matches (?tenant= / x-tenant / Host→domain), so keep it shaped like a DNS label so it can double as a
// subdomain. `domain` is optional: set it to route a registrable domain (admin./shop./www.) to the shop.
export const provisionInput = z.object({
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/, 'slug must be a DNS label')
    .refine((slug) => !RESERVED_SLUGS.includes(slug) && !ID.test(slug), 'reserved slug'),
  name: z.string().trim().min(2).max(120),
  domain: domainField.default(null),
  address: z.string().trim().max(300).default(''),
  phone: z.string().trim().max(40).default(''),
});
export type ProvisionInput = z.infer<typeof provisionInput>;

export type ProvisionResult =
  | { ok: true; id: string; slug: string; adminPassword: string }
  | { ok: false; reason: 'slug-taken' | 'domain-taken' };

const newPassword = () => randomBytes(15).toString('base64url');

// Two shops on one domain would make Host resolution ambiguous, and the shared hosts are the flagship's.
async function domainTaken(domain: string | null, id: string) {
  if (!domain) return false;
  if (id !== DEFAULT_TENANT_ID && isSharedHost(domain)) return true;
  return (await sql`SELECT 1 FROM tenants WHERE domain=${domain} AND id<>${id}`).length > 0;
}

// Create a tenant and seed the rows a shop needs so its endpoints don't 500 before the operator has
// configured anything: its own restaurant_settings (pre-launch — not accepting orders yet),
// reservation_settings (reservations off, empty weekly schedule), and its own admin_credentials so the
// shop is isolated from the env bootstrap password from day one. A strong admin password is generated,
// stored only as a PBKDF2 hash, and returned ONCE in the result for the operator to hand over (the shop
// changes it later via the tenant-scoped admin-password endpoint). The menu is left empty. The heavy
// PBKDF2 derive runs before the txn. Atomic: a taken slug or domain makes the whole call a no-op.
export async function provisionTenant(input: ProvisionInput, bootstrap: string): Promise<ProvisionResult> {
  const id = 't' + randomUUID().slice(1);
  const adminPassword = newPassword();
  const cred = await deriveCredential(adminPassword, bootstrap);
  return await transaction(async () => {
    if (await domainTaken(input.domain, id)) return { ok: false, reason: 'domain-taken' };
    const created = await insertOnce`INSERT INTO tenants(id,slug,name,domain) VALUES(${id},${input.slug},${input.name},${input.domain})`;
    if (!created.affectedRows) return { ok: false, reason: 'slug-taken' };
    await sql`INSERT INTO restaurant_settings(tenant_id,name,address,phone,preparation_minutes,accepting,accept_schedule) VALUES(${id},${input.name},${input.address},${input.phone},20,${false},${null})`;
    await sql`INSERT INTO reservation_settings(tenant_id,schedule) VALUES(${id},${'[[],[],[],[],[],[],[]]'})`;
    await sql`INSERT INTO admin_credentials(tenant_id,salt,password_hash) VALUES(${id},${cred.salt},${cred.hash})`;
    return { ok: true, id, slug: input.slug, adminPassword };
  });
}

// Replace a shop's admin password with a fresh random one, returned once. The new salt rotates the
// shop's session key, so everyone signed in to that shop's admin is signed out.
export async function resetTenantAdmin(id: string, bootstrap: string): Promise<string> {
  const adminPassword = newPassword();
  const cred = await deriveCredential(adminPassword, bootstrap);
  await transaction(async () => {
    await sql`DELETE FROM admin_credentials WHERE tenant_id=${id}`;
    await sql`INSERT INTO admin_credentials(tenant_id,salt,password_hash) VALUES(${id},${cred.salt},${cred.hash})`;
    await sql`DELETE FROM push_devices WHERE tenant_id=${id}`;
  });
  return adminPassword;
}

// Operator-facing input to copy a menu into a shop. `target` is the shop to fill (slug or tenant id);
// `source` is the shop to copy from (slug or tenant id), defaulting to the flagship tenant.
export const seedMenuInput = z.object({
  target: z.string().trim().min(1).max(64),
  source: z.string().trim().min(1).max(64).optional(),
});
export type SeedMenuInput = z.infer<typeof seedMenuInput>;

// Look a tenant up by public slug OR raw id; null if there is none. No active filter (management must
// reach disabled tenants too, to re-enable or deprovision them).
export async function findTenantRow(ref: string): Promise<(Tenant & { active: boolean }) | null> {
  const [row] = await sql`SELECT id,slug,active FROM tenants WHERE slug=${ref} OR id=${ref} LIMIT 1`;
  return row ? { id: String(row.id), slug: String(row.slug), active: Boolean(row.active) } : null;
}

export type SeedMenuResult =
  | { ok: true; items: number }
  | { ok: false; reason: 'target-missing' | 'source-missing' | 'target-not-empty' };

// Clone a source tenant's whole catalog into an EMPTY target tenant so a new shop starts with a menu
// instead of a blank screen. menu_items / option_groups / options ids are GLOBAL primary keys (they
// can't repeat across tenants), so every cloned row gets a fresh id by prefixing the source id with the
// target tenant id (`<target>:<old-id>`, see rowId for its length) — a deterministic remap that keeps every cross-table reference
// (option→group, item→group link) consistent WITHOUT a JS id-map, and copies values raw in SQL (no JSON
// decode/encode and no image round-trip through JS). menu_categories is keyed by (tenant_id,name) so it
// only needs its tenant_id swapped. What is sold out today belongs to the source shop and is not copied.
// Neither are allergens, additives and marks such as "vegan": another kitchen cooks by its own recipes.
// Photos from the source's library are copied too, so each shop can edit and delete its own. Inserts run
// parents-before-children to satisfy FK enforcement (DO SQLite runs with FKs on). Refuses a non-empty
// target so it can't double-seed. All in one transaction.
export async function seedMenu(input: SeedMenuInput): Promise<SeedMenuResult> {
  return await transaction(async () => {
    const target = (await findTenantRow(input.target))?.id;
    if (!target) return { ok: false, reason: 'target-missing' };
    const source = (await findTenantRow(input.source ?? DEFAULT_TENANT_ID))?.id;
    if (!source) return { ok: false, reason: 'source-missing' };
    const [{ c }] = await sql`SELECT COUNT(*) AS c FROM menu_items WHERE tenant_id=${target}`;
    if (Number(c) > 0) return { ok: false, reason: 'target-not-empty' };
    // A menu that was itself copied already carries its shop's prefix: swap it, so ids never grow.
    const own = source + ':';
    const skip = own.length + 1;
    const prefix = target + ':';
    // What an earlier copy left behind after its dishes were deleted. Categories of the same name stay as the owner has them.
    await sql`DELETE FROM item_option_groups WHERE group_id IN (SELECT id FROM option_groups WHERE tenant_id=${target} AND instr(id,${prefix})=1)`;
    await sql`DELETE FROM options WHERE group_id IN (SELECT id FROM option_groups WHERE tenant_id=${target} AND instr(id,${prefix})=1)`;
    await sql`DELETE FROM option_groups WHERE tenant_id=${target} AND instr(id,${prefix})=1`;
    await sql`INSERT INTO menu_categories(tenant_id,name,hidden,schedule_enabled,days,from_time,to_time,position)
      SELECT ${target},name,hidden,schedule_enabled,days,from_time,to_time,position FROM menu_categories
      WHERE tenant_id=${source} AND name NOT IN (SELECT name FROM menu_categories WHERE tenant_id=${target})`;
    await sql`INSERT INTO option_groups(id,tenant_id,name,min_select,max_select,position)
      SELECT ${prefix}||iif(instr(id,${own})=1,substr(id,${skip}),id),${target},name,min_select,max_select,position
      FROM option_groups WHERE tenant_id=${source}`;
    await sql`INSERT INTO options(id,group_id,name,price_cents,position)
      SELECT ${prefix}||iif(instr(o.id,${own})=1,substr(o.id,${skip}),o.id),
        ${prefix}||iif(instr(o.group_id,${own})=1,substr(o.group_id,${skip}),o.group_id),o.name,o.price_cents,o.position
      FROM options o JOIN option_groups g ON g.id=o.group_id WHERE g.tenant_id=${source}`;
    await sql`INSERT INTO menu_items(id,name,category,description,image,price_cents,sale_cents,hidden,i18n,spice,position,tenant_id)
      SELECT ${prefix}||iif(instr(id,${own})=1,substr(id,${skip}),id),name,category,description,image,price_cents,sale_cents,hidden,i18n,spice,position,${target}
      FROM menu_items WHERE tenant_id=${source}`;
    await sql`INSERT INTO item_option_groups(item_id,group_id,position)
      SELECT ${prefix}||iif(instr(iog.item_id,${own})=1,substr(iog.item_id,${skip}),iog.item_id),
        ${prefix}||iif(instr(iog.group_id,${own})=1,substr(iog.group_id,${skip}),iog.group_id),iog.position
      FROM item_option_groups iog JOIN menu_items mi ON mi.id=iog.item_id WHERE mi.tenant_id=${source}`;
    const library = mediaUrl('');
    const photos = await sql`SELECT DISTINCT image FROM menu_items WHERE tenant_id=${target} AND image LIKE ${library + '%'}`;
    for (const { image } of photos as { image: string }[]) {
      const id = randomUUID();
      const copied = await sql`INSERT INTO media(id,filename,mime,bytes,width,height,alt,storage,data,tenant_id)
        SELECT ${id},filename,mime,bytes,width,height,alt,storage,data,${target} FROM media WHERE id=${image.slice(library.length)}`;
      if (!copied.affectedRows) continue;
      await sql`UPDATE menu_items SET image=${mediaUrl(id)} WHERE tenant_id=${target} AND image=${image}`;
      await sql`INSERT INTO media_usage(media_id,kind,source_id,tenant_id)
        SELECT ${id},'menu',id,${target} FROM menu_items WHERE tenant_id=${target} AND image=${mediaUrl(id)}`;
    }
    // rowsWritten (what affectedRows exposes) counts index writes too, so report the true item count.
    const [{ n }] = await sql`SELECT COUNT(*) AS n FROM menu_items WHERE tenant_id=${target}`;
    return { ok: true, items: Number(n) };
  });
}

// --- Operator tenant management (superadmin) ---

// Every shop with what an operator needs at a glance: services, setup progress and recent business.
// Money counts completed (DONE) orders only, matching the shop's own report.
export async function listTenants(now = new Date()) {
  const today = berlinDayRangeUtc(now.toLocaleDateString('sv-SE', { timeZone: 'Europe/Berlin' })).start;
  const month = new Date(+now - 30 * 86400000);
  const rows = await sql`SELECT t.id,t.slug,t.name,t.domain,t.active,t.created_at,
    r.address,r.phone,r.accepting,r.accept_schedule AS "acceptSchedule",r.paused_until,r.holidays,v.reservations_enabled,
    (SELECT COUNT(*) FROM menu_items m WHERE m.tenant_id=t.id) AS menu_items,
    (SELECT COUNT(*) FROM menu_items m WHERE m.tenant_id=t.id AND m.hidden=0 AND m.allergens IS NULL) AS unstated,
    (SELECT COUNT(*) FROM orders o WHERE o.tenant_id=t.id) AS orders,
    (SELECT MAX(created_at) FROM orders o WHERE o.tenant_id=t.id) AS last_order_at,
    (SELECT COUNT(*) FROM push_devices d WHERE d.tenant_id=t.id) AS phones,
    (SELECT COUNT(*) FROM admin_credentials c WHERE c.tenant_id=t.id) AS credentials,
    (SELECT COUNT(*) FROM pages p WHERE p.tenant_id=t.id AND p.slug IN ('impressum','datenschutz') AND p.published IS NOT NULL) AS legal_pages
    FROM tenants t LEFT JOIN restaurant_settings r ON r.tenant_id=t.id
    LEFT JOIN reservation_settings v ON v.tenant_id=t.id ORDER BY t.created_at`;
  const recent = await sql`SELECT tenant_id,COUNT(*) AS orders_30d,
    SUM(CASE WHEN status='DONE' THEN total_cents ELSE 0 END) AS revenue_30d_cents,
    SUM(CASE WHEN created_at>=${today} THEN 1 ELSE 0 END) AS orders_today,
    SUM(CASE WHEN cancel_reason='no-answer' THEN 1 ELSE 0 END) AS missed_30d
    FROM orders WHERE created_at>=${month} GROUP BY tenant_id`;
  const byTenant = new Map<string, Record<string, unknown>>(
    recent.map((r: Record<string, unknown>) => [String(r.tenant_id), r]),
  );
  return rows.map((r: Record<string, any>) => {
    const { accepting, acceptSchedule: schedule, ...rules } = toShop(r);
    const closed = closedReason({ ...rules, accepting, acceptSchedule: schedule }, now);
    const stats = byTenant.get(String(r.id));
    const flagship = r.id === DEFAULT_TENANT_ID;
    return {
      id: r.id,
      slug: r.slug,
      name: r.name,
      domain: r.domain,
      active: Boolean(r.active),
      created_at: r.created_at,
      flagship,
      address: r.address ?? '',
      phone: r.phone ?? '',
      accepting,
      acceptingNow: closed === null,
      closedReason: closed,
      reservations: Boolean(r.reservations_enabled),
      menu_items: Number(r.menu_items),
      orders: Number(r.orders),
      orders_today: Number(stats?.orders_today ?? 0),
      orders_30d: Number(stats?.orders_30d ?? 0),
      revenue_30d_cents: Number(stats?.revenue_30d_cents ?? 0),
      missed_30d: Number(stats?.missed_30d ?? 0),
      last_order_at: r.last_order_at,
      setup: {
        contact: !!r.address && !!r.phone,
        menu: Number(r.menu_items) > 0,
        allergens: Number(r.menu_items) > 0 && !Number(r.unstated),
        hours: !!schedule?.some((day) => day.length),
        password: Number(r.credentials) > 0,
        alerts: Number(r.phones) > 0,
        // The flagship's legal pages are built into the site itself.
        legal: flagship || Number(r.legal_pages) === 2,
        live: accepting,
      },
    };
  });
}

export const tenantPatch = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    domain: z.union([z.null(), domainField]).optional(), // null or '' clears the domain mapping
    active: z.boolean().optional(),
  })
  .refine((x) => x.name !== undefined || x.domain !== undefined || x.active !== undefined, {
    message: 'nothing to update',
  });
export type TenantPatch = z.infer<typeof tenantPatch>;
export type UpdateTenantResult = 'ok' | 'not-found' | 'disable-default' | 'domain-taken';

// Update a tenant's name/domain/active — never its slug (the stable public handle). Refuses to disable
// the flagship tenant, which is the hardcoded host-resolution fallback. The name is also the shop's
// public name, so it is written to restaurant_settings too (admin-settings mirrors it back).
export async function updateTenant(id: string, patch: TenantPatch): Promise<UpdateTenantResult> {
  if (id === DEFAULT_TENANT_ID && patch.active === false) return 'disable-default';
  return await transaction(async () => {
    const [cur] = await sql`SELECT name,domain,active FROM tenants WHERE id=${id}`;
    if (!cur) return 'not-found';
    const name = patch.name ?? String(cur.name);
    const domain = patch.domain !== undefined ? patch.domain : ((cur.domain as string | null) ?? null);
    const active = patch.active !== undefined ? patch.active : Boolean(cur.active);
    if (patch.domain !== undefined && (await domainTaken(domain, id))) return 'domain-taken';
    await sql`UPDATE tenants SET name=${name},domain=${domain},active=${active} WHERE id=${id}`;
    if (patch.name !== undefined) await sql`UPDATE restaurant_settings SET name=${name} WHERE tenant_id=${id}`;
    return 'ok';
  });
}

export type DeprovisionResult = 'ok' | 'not-found' | 'is-default' | 'bad-confirm';

// Permanently delete a tenant and EVERY row it owns. Destructive and irreversible. Guards: never the
// flagship tenant, and the caller must echo the tenant's slug as `confirm`. Deletes children before
// parents so the v12 tenant FKs (NO ACTION) hold at each step; one transaction, so any failure rolls
// back with nothing deleted. The three childless-of-tenant tables (item_option_groups / options /
// page_blocks carry no tenant_id) are cleared via their parents' ids.
export async function deprovisionTenant(id: string, confirm: string): Promise<DeprovisionResult> {
  if (id === DEFAULT_TENANT_ID) return 'is-default';
  return await transaction(async () => {
    const [cur] = await sql`SELECT slug FROM tenants WHERE id=${id}`;
    if (!cur) return 'not-found';
    if (confirm !== String(cur.slug)) return 'bad-confirm';
    await sql`DELETE FROM item_option_groups WHERE item_id IN (SELECT id FROM menu_items WHERE tenant_id=${id}) OR group_id IN (SELECT id FROM option_groups WHERE tenant_id=${id})`;
    await sql`DELETE FROM options WHERE group_id IN (SELECT id FROM option_groups WHERE tenant_id=${id})`;
    await sql`DELETE FROM page_blocks WHERE page_id IN (SELECT id FROM pages WHERE tenant_id=${id})`;
    await sql`DELETE FROM media_usage WHERE tenant_id=${id}`;
    await sql`DELETE FROM posts WHERE tenant_id=${id}`;
    await sql`DELETE FROM announcements WHERE tenant_id=${id}`;
    await sql`DELETE FROM menu_items WHERE tenant_id=${id}`;
    await sql`DELETE FROM menu_categories WHERE tenant_id=${id}`;
    await sql`DELETE FROM option_groups WHERE tenant_id=${id}`;
    await sql`DELETE FROM orders WHERE tenant_id=${id}`;
    await sql`DELETE FROM reservations WHERE tenant_id=${id}`;
    await sql`DELETE FROM pages WHERE tenant_id=${id}`;
    await sql`DELETE FROM promotions WHERE tenant_id=${id}`;
    await sql`DELETE FROM form_submissions WHERE tenant_id=${id}`;
    await sql`DELETE FROM restaurant_settings WHERE tenant_id=${id}`;
    await sql`DELETE FROM reservation_settings WHERE tenant_id=${id}`;
    await sql`DELETE FROM admin_credentials WHERE tenant_id=${id}`;
    await sql`DELETE FROM push_devices WHERE tenant_id=${id}`;
    await sql`DELETE FROM visits WHERE tenant_id=${id}`;
    await sql`DELETE FROM media WHERE tenant_id=${id}`;
    await sql`DELETE FROM tenants WHERE id=${id}`;
    return 'ok';
  });
}
