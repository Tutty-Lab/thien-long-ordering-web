import { z } from 'zod';
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const bookingStatus = z.enum(['pending', 'confirmed', 'seated', 'cancelled', 'no_show']);
export const settingsInput = z
  .object({
    reservations_enabled: z.boolean(),
    slot_minutes: z.number().int().min(5).max(240),
    max_party: z.number().int().min(1).max(30),
    lead_minutes: z.number().int().min(0).max(525600),
    window_days: z.number().int().min(1).max(365),
    capacity_per_slot: z.number().int().min(1).max(3000).nullable(),
    /** Whoever books may choose dishes for the table at once. */
    preorder: z.boolean().default(false),
    schedule: z.array(z.array(z.tuple([time, time]).refine(([a, b]) => a < b)).max(4)).length(7),
  })
  .refine((x) => !x.reservations_enabled || x.schedule.some((day) => day.length));
export type Settings = z.infer<typeof settingsInput>;
export const bookingInput = z.object({
  key: z.uuid(),
  reserved_at: z.iso.datetime(),
  name: z.string().trim().min(2).max(120),
  phone: z
    .string()
    .trim()
    .regex(/^[+\d() .-]{7,30}$/)
    .refine((s) => s.replace(/\D/g, '').length >= 6),
  email: z.email().max(160).optional(),
  party_size: z.number().int().min(1).max(30),
  note: z.string().trim().max(500).default(''),
});
export type Booking = z.infer<typeof bookingInput> & {
  id: string;
  status: z.infer<typeof bookingStatus>;
  /** What the guests have ordered for their table. */
  orders?: {
    number: number;
    status: string;
    total_cents: number;
    note: string;
    items: { name: string; quantity: number; unitCents: number; note?: string; options?: { id: string; name: string; price_cents: number }[] }[];
  }[];
};
export type Slots = {
  slots: { at: string; time: string; remaining: number }[];
  max_party: number;
  lastDate: string;
  preorder?: boolean;
};
