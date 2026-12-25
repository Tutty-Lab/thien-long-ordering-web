import { sql } from './db.js';
import type { DeliveryArea } from './delivery.js';
import { closedReason, opensAt, berlinDate, type OrderingRules } from './ordering.js';
import { currentTenant, tenantId } from './tenant.js';

export type Shop = OrderingRules & {
  name: string;
  address: string;
  phone: string;
  pauseMessage: string;
  autoAccept: boolean;
  /** An order nobody has answered after this many minutes is refused by itself; 0 lets the guest wait. */
  answerMinutes: number;
  logo: string;
  accent: string;
  /** Guests may order from their table, usually through the QR code on it. */
  tableOrders: boolean;
  /** What the ordering page speaks until the guest picks a language. */
  language: string;
  /** The shop has a promotion that needs a code, so its checkout asks for one. */
  coupons: boolean;
  reservations: boolean;
  /** The shop's own drivers are at work. Counts only once there are areas. */
  delivery: boolean;
  deliveryAreas: DeliveryArea[];
};

/** A restaurant_settings row as the rules in ordering.ts expect it. */
export const toShop = (r: Record<string, any>): Shop => ({
  name: r.name ?? '',
  address: r.address ?? '',
  phone: r.phone ?? '',
  accepting: Boolean(r.accepting),
  acceptSchedule: Array.isArray(r.acceptSchedule) ? r.acceptSchedule : null,
  pausedUntil: r.paused_until ?? null,
  pauseMessage: r.pause_message ?? '',
  holidays: Array.isArray(r.holidays) ? r.holidays : [],
  preparationMinutes: Number(r.preparation_minutes ?? 20),
  orderAhead: Number(r.order_ahead ?? 0),
  autoAccept: Boolean(r.auto_accept),
  answerMinutes: Number(r.answer_minutes ?? 15),
  logo: r.logo ?? '',
  accent: r.accent ?? '',
  tableOrders: Boolean(r.table_orders),
  language: r.language ?? 'de',
  coupons: Boolean(r.coupons),
  reservations: Boolean(r.reservations_enabled),
  delivery: Boolean(r.delivery),
  deliveryAreas: Array.isArray(r.deliveryAreas) ? r.deliveryAreas : [],
});

export async function readShop(): Promise<Shop> {
  const [row] =
    await sql`SELECT name,address,phone,preparation_minutes,accepting,accept_schedule AS "acceptSchedule",paused_until,pause_message,holidays,order_ahead,auto_accept,answer_minutes,logo,accent,table_orders,language,delivery,delivery_areas AS "deliveryAreas",(SELECT reservations_enabled FROM reservation_settings WHERE tenant_id=${tenantId()}) AS reservations_enabled,EXISTS(SELECT 1 FROM promotions WHERE active=true AND coupon<>'' AND (max_uses IS NULL OR used<max_uses) AND tenant_id=${tenantId()}) AS coupons FROM restaurant_settings WHERE tenant_id=${tenantId()}`;
  return toShop(row ?? {});
}

/** What a guest's page needs to know about the shop. */
export function publicShop(shop: Shop, now = new Date()) {
  const reason = closedReason(shop, now);
  return {
    slug: currentTenant().slug,
    name: shop.name,
    address: shop.address,
    phone: shop.phone,
    logo: shop.logo,
    accent: shop.accent,
    language: shop.language,
    preparation_minutes: shop.preparationMinutes,
    acceptSchedule: shop.acceptSchedule,
    holidays: shop.holidays.filter((h) => h.to >= berlinDate(now)),
    acceptingNow: reason === null,
    closedReason: reason,
    closedMessage: reason === 'paused' ? shop.pauseMessage : '',
    opensAt: reason ? opensAt(shop, now) : null,
    orderAhead: shop.accepting && shop.acceptSchedule?.some((day) => day.length) ? shop.orderAhead : 0,
    // Codes by SMS need a provider account; until one is connected the checkout skips that step.
    phoneVerification: false,
    coupons: shop.coupons,
    tableOrders: shop.tableOrders,
    reservations: shop.reservations,
    /** Where the shop delivers at the moment; empty: guests come and collect. */
    delivery: shop.delivery ? shop.deliveryAreas : [],
    /** The shop has drivers, only not at the moment: its owner gets a button to send them out again. */
    deliveryOff: !shop.delivery && shop.deliveryAreas.length > 0,
  };
}

type App = { path: string; icon: string; name?: (shop: string) => string; short?: string };
const APPS: Record<string, App> = {
  order: { path: '/', icon: '' },
  admin: { path: '/admin', icon: 'admin' },
  kitchen: { path: '/bep', icon: 'bep', name: (shop) => 'Bếp · ' + shop, short: 'Bếp' },
  superadmin: { path: '/superadmin', icon: 'admin', name: () => 'Quản lý các tiệm', short: 'Các tiệm' },
};
/** What a phone needs to put one of our pages on its home screen. `query` keeps the shop in the address on a shared host. */
export function manifest(shop: Shop, app: unknown, query: string) {
  const { path, icon, name = String, short } = APPS[Object.hasOwn(APPS, String(app)) ? String(app) : 'order'];
  const picture = (size: number) => ({ src: `/app/${icon}-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any maskable' });
  return {
    id: path + query,
    name: name(shop.name),
    short_name: short ?? shop.name,
    start_url: path + query,
    scope: '/',
    display: 'standalone',
    background_color: '#ffffff',
    theme_color: '#ffffff',
    icons: icon ? [picture(192), picture(512)] : shop.logo ? [{ src: shop.logo, sizes: 'any' }] : [],
  };
}
