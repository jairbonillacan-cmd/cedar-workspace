import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  createTranslator,
  dictionaries,
  en,
  es,
  formatCredits,
  formatDuration,
  formatRelativeDate,
  formatShortDateTime,
  formatStorageBytes,
  isSupportedLocale,
  translate,
} from '../src/index';

function flattenDictionary(
  obj: Readonly<Record<string, unknown>>,
  prefix = '',
): ReadonlyArray<readonly [string, string]> {
  const entries: Array<readonly [string, string]> = [];

  for (const [key, value] of Object.entries(obj)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      entries.push([path, value]);
    } else if (typeof value === 'object' && value !== null) {
      entries.push(...flattenDictionary(value as Readonly<Record<string, unknown>>, path));
    }
  }

  return entries;
}

function extractPlaceholders(value: string): string[] {
  const matches = value.matchAll(/\{([a-zA-Z0-9_]+)\}/g);
  const tokens = new Set<string>();

  for (const match of matches) {
    const token = match[1];
    if (token !== undefined) {
      tokens.add(token);
    }
  }

  return [...tokens].sort();
}

describe('locale dictionary parity', () => {
  it('keeps exact structural key parity between es and en', () => {
    const esEntries = flattenDictionary(es);
    const enEntries = flattenDictionary(en);

    const esKeys = esEntries.map(([key]) => key).sort();
    const enKeys = enEntries.map(([key]) => key).sort();

    expect(esKeys).toEqual(enKeys);
    expect(esKeys.length).toBeGreaterThan(80);

    for (const [, value] of [...esEntries, ...enEntries]) {
      expect(value.trim().length).toBeGreaterThan(0);
    }
  });

  it('keeps identical interpolation placeholders for every key across es and en', () => {
    const esMap = new Map(flattenDictionary(es));
    const enMap = new Map(flattenDictionary(en));

    for (const [key, esValue] of esMap) {
      const enValue = enMap.get(key);
      expect(enValue).toBeDefined();
      expect(extractPlaceholders(enValue ?? '')).toEqual(extractPlaceholders(esValue));
    }
  });

  it('covers every ApiErrorCode in both dictionaries', () => {
    const expectedErrorCodes = [
      'UNAUTHORIZED',
      'FORBIDDEN',
      'NOT_FOUND',
      'VALIDATION_ERROR',
      'INSUFFICIENT_CREDITS',
      'STORAGE_QUOTA_EXCEEDED',
      'ATTACHMENT_LIMIT_EXCEEDED',
      'RATE_LIMITED',
      'TURNSTILE_FAILED',
      'CONFLICT',
      'INTERNAL_ERROR',
    ] as const;

    expect(Object.keys(es.errors).sort()).toEqual([...expectedErrorCodes].sort());
    expect(Object.keys(en.errors).sort()).toEqual([...expectedErrorCodes].sort());
  });
});

describe('translator and interpolation', () => {
  it('resolves keys and interpolates parameters cleanly in es and en', () => {
    const tEs = createTranslator('es');
    const tEn = createTranslator('en');

    expect(DEFAULT_LOCALE).toBe('es');
    expect(SUPPORTED_LOCALES).toEqual(['es', 'en']);
    expect(tEs.locale).toBe('es');
    expect(tEn.locale).toBe('en');
    expect(tEs.dictionary).toBe(dictionaries.es);

    expect(tEs('nav.notes')).toBe('Notas');
    expect(tEn('nav.notes')).toBe('Notes');
    expect(tEs('tasks.emptyTitle')).toBe('Aún no tienes tareas');
    expect(tEn('tasks.emptyTitle')).toBe('No tasks yet');
    expect(tEs('calendar.emptyTitle')).toBe('Tu agenda está despejada');
    expect(tEn('calendar.emptyTitle')).toBe('Your schedule is clear');
    expect(tEs.t('notes.planWithAi')).toBe('Planear con IA');
    expect(tEn.t('notes.planWithAi')).toBe('Plan with AI');

    expect(tEs('auth.welcomeTitle', { appName: 'Cedar' })).toBe('Te damos la bienvenida a Cedar');
    expect(tEn('auth.welcomeTitle', { appName: 'Cedar' })).toBe('Welcome to Cedar');

    expect(tEs('notes.syncPendingUploads', { count: 3 })).toBe('3 subidas pendientes');
    expect(tEn('notes.syncPendingUploads', { count: 3 })).toBe('3 pending uploads');

    expect(tEs('credits.remaining', { count: 42 })).toBe('42 créditos disponibles');
    expect(tEn('credits.remaining', { count: 42 })).toBe('42 credits remaining');

    expect(tEs('credits.usedOfTotal', { used: 25, total: 100 })).toBe('25 de 100 créditos usados');
    expect(tEn('credits.usedOfTotal', { used: 25, total: 100 })).toBe('25 of 100 credits used');

    expect(translate('en', 'credits.storageUsed', { used: '12 MB', total: '150 MB' })).toBe(
      '12 MB of 150 MB storage used',
    );
  });

  it('handles missing params, default locale, and avoids double interpolation', () => {
    const tDefault = createTranslator();

    expect(tDefault.locale).toBe('es');
    expect(tDefault('auth.welcomeTitle')).toBe('Te damos la bienvenida a {appName}');
    expect(tDefault('credits.usedOfTotal', { used: 10 })).toBe('10 de {total} créditos usados');
    expect(tDefault('credits.usedOfTotal', { used: '{total}', total: 100 })).toBe(
      '{total} de 100 créditos usados',
    );

    expect(isSupportedLocale('es')).toBe(true);
    expect(isSupportedLocale('en')).toBe(true);
    expect(isSupportedLocale('fr')).toBe(false);
  });
});

describe('formatting helpers', () => {
  it('formats credits with singular/plural rules in es and en', () => {
    expect(formatCredits(0, 'es')).toBe('0 créditos');
    expect(formatCredits(1, 'es')).toBe('1 crédito');
    expect(formatCredits(100, 'es')).toBe('100 créditos');
    expect(formatCredits(-1, 'es')).toBe('-1 crédito');
    expect(formatCredits(-0, 'es')).toBe('0 créditos');
    expect(formatCredits(Number.NaN, 'es')).toBe('0 créditos');

    expect(formatCredits(0, 'en')).toBe('0 credits');
    expect(formatCredits(1, 'en')).toBe('1 credit');
    expect(formatCredits(2000, 'en')).toBe('2,000 credits');
  });

  it('formats storage bytes across B, KB, MB, and GB', () => {
    expect(formatStorageBytes(0, 'es')).toBe('0 B');
    expect(formatStorageBytes(-10, 'es')).toBe('0 B');
    expect(formatStorageBytes(512, 'en')).toBe('512 B');
    expect(formatStorageBytes(1024, 'en')).toBe('1 KB');
    expect(formatStorageBytes(1536, 'es')).toBe('1,5 KB');
    expect(formatStorageBytes(1536, 'en')).toBe('1.5 KB');
    expect(formatStorageBytes(5 * 1024 * 1024, 'en')).toBe('5 MB');
    expect(formatStorageBytes(150 * 1024 * 1024, 'es')).toBe('150 MB');
    expect(formatStorageBytes(5120 * 1024 * 1024, 'en')).toBe('5 GB');
    expect(formatStorageBytes(1024 * 1024 - 1, 'en')).toBe('1 MB');
  });

  it('formats durations as zero-padded mm:ss for tabular-nums', () => {
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(-12)).toBe('00:00');
    expect(formatDuration(Number.NaN)).toBe('00:00');
    expect(formatDuration(5)).toBe('00:05');
    expect(formatDuration(59.9)).toBe('00:59');
    expect(formatDuration(60)).toBe('01:00');
    expect(formatDuration(270)).toBe('04:30');
    expect(formatDuration(300)).toBe('05:00');
    expect(formatDuration(3661)).toBe('61:01');
  });

  it('formats relative dates cleanly in es and en', () => {
    const now = new Date(2026, 11, 6, 12, 0, 0);

    expect(formatRelativeDate(new Date(2026, 11, 6, 8, 30, 0), 'es', now)).toBe('hoy');
    expect(formatRelativeDate(new Date(2026, 11, 5, 22, 0, 0), 'es', now)).toBe('ayer');
    expect(formatRelativeDate(new Date(2026, 11, 7, 7, 0, 0), 'es', now)).toBe('mañana');
    expect(formatRelativeDate('2026-12-06', 'en', now)).toBe('today');
    expect(formatRelativeDate('2026-12-05', 'en', now)).toBe('yesterday');
    expect(formatRelativeDate('2026-12-07', 'en', now)).toBe('tomorrow');
    expect(formatRelativeDate('2026-12-01', 'en', now)).toBe('5 days ago');
    expect(formatRelativeDate('2026-12-10', 'en', now)).toBe('in 4 days');
    expect(formatRelativeDate('2026-11-22', 'en', now)).toBe('2 weeks ago');
    expect(formatRelativeDate('2026-10-06', 'en', now)).toBe('2 months ago');
    expect(formatRelativeDate('2025-12-06', 'en', now)).toBe('last year');
    expect(formatRelativeDate('not-a-date', 'es', now)).toBe('');
  });

  it('formats short date and time respecting explicit timeZone', () => {
    const esOutput = formatShortDateTime('2026-12-06T14:30:00Z', 'es', 'UTC');
    const enOutput = formatShortDateTime('2026-12-06T14:30:00Z', 'en', 'UTC');

    expect(esOutput).toContain('6');
    expect(esOutput).toContain('14:30');
    expect(enOutput).toContain('Dec');
    expect(enOutput).toContain('6');
    expect(enOutput).toContain('30');
    expect(formatShortDateTime('invalid', 'en', 'UTC')).toBe('');
  });
});

describe('anti-slop copy guardrails', () => {
  const EMOJI_PATTERN = /\p{Extended_Pictographic}/u;
  const EXCLAMATION_PATTERN = /[!¡]/;
  const BANNED_BUZZWORDS: readonly RegExp[] = [
    /\bpotenciado por ia\b/i,
    /\bpowered by ai\b/i,
    /\bai-powered\b/i,
    /\bsupercarg\w*/i,
    /\bsupercharge\w*/i,
    /\bsuperpoder\w*/i,
    /\bmágic\w*/i,
    /\bmagic\w*/i,
    /\brevolucion\w*/i,
    /\brevolutioniz\w*/i,
    /\bincreíble\w*/i,
    /\bincredible\b/i,
    /\bamazing\b/i,
    /\bawesome\b/i,
    /\basombros\w*/i,
    /\bunleash\b/i,
    /\bgame-?changer\b/i,
    /\bdisruptiv\w*/i,
    /\bnext-?gen\b/i,
  ];

  it('contains zero emojis, exclamation marks, or marketing hype across es and en', () => {
    const allEntries = [
      ...flattenDictionary(es).map(([key, value]) => [`es.${key}`, value] as const),
      ...flattenDictionary(en).map(([key, value]) => [`en.${key}`, value] as const),
    ];

    for (const [key, value] of allEntries) {
      expect(EMOJI_PATTERN.test(value), `Emoji found in ${key}: "${value}"`).toBe(false);
      expect(EXCLAMATION_PATTERN.test(value), `Exclamation mark found in ${key}: "${value}"`).toBe(
        false,
      );

      for (const pattern of BANNED_BUZZWORDS) {
        expect(pattern.test(value), `Banned hype term ${pattern} found in ${key}: "${value}"`).toBe(
          false,
        );
      }
    }
  });

  it('decouples brand naming via {appName} interpolation', () => {
    expect(es.auth.welcomeTitle).toContain('{appName}');
    expect(en.auth.welcomeTitle).toContain('{appName}');
  });
});
