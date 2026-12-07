/**
 * Cloudflare D1 enforces a hard maximum of 100 bound SQL parameters per statement.
 * Chunking `inArray(...)` lookups to 80 items leaves headroom for accompanying predicates
 * (`user_id`, `deleted_at`, joins, limits) without risking `too many SQL variables`.
 */
export const D1_SAFE_IN_CHUNK_SIZE = 80;

export function chunkArray<T>(
  items: readonly T[],
  chunkSize: number = D1_SAFE_IN_CHUNK_SIZE,
): T[][] {
  if (items.length === 0) {
    return [];
  }
  const safeSize = Math.max(1, Math.floor(chunkSize));
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize));
  }
  return chunks;
}
