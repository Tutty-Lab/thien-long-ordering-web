import { z } from 'zod';
import { link } from './pages-contract.js';
import { localized } from './media-contract.js';
export const announcementInput = z
  .object({
    kind: z.enum(['banner', 'popup']),
    content: z.object({
      title: localized.refine((x) => Object.values(x).some((v) => v?.trim())),
      body: localized.default({}),
      ctaLabel: localized.default({}),
      ctaHref: link.default(''),
    }),
    active: z.boolean().default(true),
    dismissible: z.boolean().default(true),
    media_id: z.uuid().nullable().default(null),
    starts_at: z.iso.datetime().nullable().default(null),
    ends_at: z.iso.datetime().nullable().default(null),
  })
  .refine((x) => !x.starts_at || !x.ends_at || Date.parse(x.starts_at) < Date.parse(x.ends_at));
export type Announcement = z.infer<typeof announcementInput> & { id: string };
export function current(x: Announcement, now = Date.now()) {
  return (
    x.active && (!x.starts_at || Date.parse(x.starts_at) <= now) && (!x.ends_at || now < Date.parse(x.ends_at))
  );
}
