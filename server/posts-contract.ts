import { z } from 'zod';
import { localized } from './media-contract.js';
import { rich } from './pages-contract.js';
export const postSlug = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
export const postInput = z
  .object({
    slug: postSlug,
    title: localized.refine((v) => Object.values(v).some((t) => t?.trim())),
    excerpt: localized.default({}),
    body: rich,
    cover_media_id: z.uuid().nullable().default(null),
    status: z.enum(['draft', 'published']).default('draft'),
    seo_title: localized.default({}),
    seo_description: localized.default({}),
    published_at: z.iso.datetime().nullable().default(null),
  })
  .refine((p) => p.status !== 'published' || Object.values(p.body).some((t) => t?.trim()));
export type Article = z.infer<typeof postInput> & { id: string };
