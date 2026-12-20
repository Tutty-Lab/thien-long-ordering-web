import { z } from 'zod';
export const localized = z.object({
  de: z.string().max(1000).optional(),
  vi: z.string().max(1000).optional(),
  en: z.string().max(1000).optional(),
});
export type Localized = z.infer<typeof localized>;
export function translate(x: Localized | undefined, lang: keyof Localized) {
  return x?.[lang] || x?.de || x?.vi || x?.en || '';
}
export const mediaAlt = z.object({ id: z.uuid(), alt: localized });
export const mediaUpload = z.object({
  filename: z.string().trim().min(1).max(200),
  data: z.string().max(175000).startsWith('data:image/'),
  alt: localized.default({}),
});
export const mediaUrl = (id: string) => '/api/index?action=media&id=' + id;
