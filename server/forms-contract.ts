import { z } from 'zod';
export const formState = z.enum(['new', 'read', 'archived']);
export const contactInput = z
  .object({
    name: z.string().trim().min(2).max(120),
    email: z.email().max(160).optional(),
    phone: z
      .string()
      .trim()
      .regex(/^[+() 0-9.-]{7,30}$/)
      .optional(),
    message: z.string().trim().min(2).max(4000),
    website: z.literal('').optional(),
    meta: z.object({ locale: z.enum(['vi', 'de', 'en']), page: z.literal('kontakt') }).optional(),
  })
  .refine((x) => !!(x.email || x.phone));
export type Message = z.infer<typeof contactInput> & {
  id: string;
  created_at: string;
  status: z.infer<typeof formState>;
};
