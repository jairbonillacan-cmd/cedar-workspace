import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common';

export const TAG_SLUG_MAX_LENGTH = 32;

export const TagSlugSchema = z
  .string()
  .min(1)
  .max(TAG_SLUG_MAX_LENGTH)
  .regex(
    /^[a-z0-9]+(?:-[a-z0-9]+)*$/,
    'Tag slug must contain only lowercase a-z, 0-9, and hyphens',
  );
export type TagSlug = z.infer<typeof TagSlugSchema>;

export const TagSchema = z.object({
  id: IdSchema,
  userId: IdSchema,
  name: z.string().trim().min(1).max(TAG_SLUG_MAX_LENGTH),
  slug: TagSlugSchema,
  usageCount: z.number().int().nonnegative().optional(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type Tag = z.infer<typeof TagSchema>;

export function normalizeTagSlug(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/\p{Mn}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, TAG_SLUG_MAX_LENGTH)
    .replace(/-+$/g, '');
}
