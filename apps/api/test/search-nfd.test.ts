import { afterEach, describe, expect, it } from 'vitest';
import { type TestD1Database, createTestD1 } from '../src/db/test-d1';
import { createSearchService, sanitizeFts5Query } from '../src/modules/search';

describe('Search NFD Spanish diacritics normalization', () => {
  const openDbs: TestD1Database[] = [];

  function openDb(): TestD1Database {
    const d1 = createTestD1();
    openDbs.push(d1);
    return d1;
  }

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  it('normalizes NFD decomposed Spanish input to NFC before FTS5 token extraction', () => {
    // macOS / iOS NFD decomposed strings split words on U+0301 / U+0303 / U+0308 without NFC normalization
    expect(sanitizeFts5Query('reunio\u0301n')).toBe('"reunión"*');
    expect(sanitizeFts5Query('man\u0303ana')).toBe('"mañana"*');
    expect(sanitizeFts5Query('lingu\u0308i\u0301stica')).toBe('"lingüística"*');
    expect(sanitizeFts5Query('reunio\u0301n dis\u0303en\u0303o a\u0301rbol')).toBe(
      '"reunión"* "dis"* "eño"* "árbol"*',
    );
    expect(sanitizeFts5Query('reunio\u0301n man\u0303ana')).toBe('"reunión"* "mañana"*');
  });

  it('matches NFC-indexed Spanish notes when queried with NFD decomposed strings end-to-end', async () => {
    const d1 = openDb();
    const nowMs = Date.now();
    const nowIso = '2026-12-08T10:00:00.000Z';

    await d1
      .prepare(
        `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('user-nfd', 'NFD User', 'nfd@cedar.local', 1, ?, ?)`,
      )
      .bind(nowMs, nowMs)
      .run();

    await d1
      .prepare(
        `INSERT INTO notes (id, user_id, title, body, created_at, updated_at)
         VALUES ('note-nfd-1', 'user-nfd', 'Reunión de diseño', 'Revisar lingüística y agenda mañana.', ?, ?)`,
      )
      .bind(nowIso, nowIso)
      .run();

    const search = createSearchService({ d1 });

    const resAccent = await search.search('user-nfd', { q: 'reunio\u0301n' });
    expect(resAccent.results.map((r) => r.entityId)).toEqual(['note-nfd-1']);

    const resTilde = await search.search('user-nfd', { q: 'man\u0303ana' });
    expect(resTilde.results.map((r) => r.entityId)).toEqual(['note-nfd-1']);

    const resDiaeresis = await search.search('user-nfd', { q: 'lingu\u0308i\u0301stica' });
    expect(resDiaeresis.results.map((r) => r.entityId)).toEqual(['note-nfd-1']);
  });
});
