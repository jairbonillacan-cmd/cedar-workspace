import { z } from 'zod';
import { IdSchema, IsoDateTimeSchema } from './common';
import { TAG_SLUG_MAX_LENGTH, normalizeTagSlug } from './constants';

export { TAG_SLUG_MAX_LENGTH, normalizeTagSlug };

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
