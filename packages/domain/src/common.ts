import { z } from 'zod';
import { API_ERROR_CODES } from './constants';

export { API_ERROR_CODES };

export const IdSchema = z.string().trim().min(1).max(128);
export type Id = z.infer<typeof IdSchema>;

export const IsoDateTimeSchema = z.string().datetime({ offset: true });
export type IsoDateTime = z.infer<typeof IsoDateTimeSchema>;

export const TimeOfDaySchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Time must use 24-hour HH:MM format');
export type TimeOfDay = z.infer<typeof TimeOfDaySchema>;

export const LocaleSchema = z.enum(['es', 'en']);
export type Locale = z.infer<typeof LocaleSchema>;

export const ThemeModeSchema = z.enum(['light', 'dark', 'system']);
export type ThemeMode = z.infer<typeof ThemeModeSchema>;

export const ApiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof ApiErrorCodeSchema>;

export const ApiErrorResponseSchema = z.object({
  error: z.object({
    code: ApiErrorCodeSchema,
    message: z.string().min(1),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().min(1).optional(),
  }),
});
export type ApiErrorResponse = z.infer<typeof ApiErrorResponseSchema>;

export const UserProfileSchema = z.object({
  id: IdSchema,
  email: z.string().email(),
  emailVerified: z.boolean(),
  name: z.string().trim().min(1).max(120),
  avatarUrl: z.string().url().nullable(),
  locale: LocaleSchema,
  theme: ThemeModeSchema,
  timezone: z.string().trim().min(1).max(64),
  defaultAiEnabled: z.boolean(),
  autoAcceptAi: z.boolean(),
  quietHoursStart: TimeOfDaySchema.nullable(),
  quietHoursEnd: TimeOfDaySchema.nullable(),
  morningDigestTime: TimeOfDaySchema.nullable(),
  morningDigestEmailEnabled: z.boolean(),
  createdAt: IsoDateTimeSchema,
  updatedAt: IsoDateTimeSchema,
});
export type UserProfile = z.infer<typeof UserProfileSchema>;
