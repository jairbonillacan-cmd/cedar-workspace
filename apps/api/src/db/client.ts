import { type DrizzleD1Database, drizzle } from 'drizzle-orm/d1';
import * as schema from './schema';

export type CedarDb = DrizzleD1Database<typeof schema>;

export function createDb(d1: D1Database): CedarDb {
  return drizzle(d1, { schema });
}
