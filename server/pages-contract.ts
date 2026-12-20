import {z} from 'zod';
import {localized} from './media-contract.js';
export const slugs=z.enum(['home','speisekarte','kontakt','impressum','datenschutz']);
export const blockTypes=z.enum(['hero','richtext','image','gallery','cards','cta','map','hours','menu_preview','spacer']);
export const link=z.string().max(800).refine(val=>!val||(!/[-\u0020\\]/.test(val)&&(/^https:\/\/[^/]/i.test(val)&&URL.canParse(val)||/^\/(?!\/)/.test(val))));
export const rich=z.object({de:z.string().max(40000).optional(),vi:z.string().max(40000).optional(),en:z.string().max(40000).optional()});
export const blockInput=z.object({id:z.uuid(),type:blockTypes,sort:z.number().int().min(0).max(1000),visible:z.boolean(),data:z.object({
 heading:localized.default({}),body:rich.default({}),label:localized.default({}),href:link.default(''),images:z.array(z.uuid()).max(20).default([]),
 size:z.number().int().min(8).max(160).default(32)
})});
export const pageInput=z.object({title:localized,seo_title:localized.default({}),seo_description:localized.default({}),status:z.enum(['draft','published']),blocks:z.array(blockInput).max(80).optional()});
export type Block=z.infer<typeof blockInput>;
export type SitePage=Omit<z.infer<typeof pageInput>,'blocks'>&{slug:string;blocks:Block[]};
