import { en } from "./locales/en";
import { type TranslationDictionary, es } from "./locales/es";

export type SupportedLocale = "es" | "en";

export const SUPPORTED_LOCALES: readonly SupportedLocale[] = ["es", "en"] as const;
export const DEFAULT_LOCALE: SupportedLocale = "es";

export const dictionaries: Readonly<Record<SupportedLocale, TranslationDictionary>> = {
  es,
  en,
};

type JoinKey<Prefix extends string, Key extends string> = `${Prefix}.${Key}`;

type NestedKeys<T> = {
  [K in keyof T & string]: T[K] extends string ? K : JoinKey<K, NestedKeys<T[K]>>;
}[keyof T & string];

export type TranslationKey = NestedKeys<TranslationDictionary>;
export type TranslationParams = Readonly<Record<string, string | number>>;
export type TranslateFn = (key: TranslationKey, params?: TranslationParams) => string;

export interface Translator {
  (key: TranslationKey, params?: TranslationParams): string;
  readonly locale: SupportedLocale;
  readonly dictionary: TranslationDictionary;
  readonly t: TranslateFn;
}

const INTERPOLATION_PATTERN = /\{([a-zA-Z0-9_]+)\}/g;

export function isSupportedLocale(value: string): value is SupportedLocale {
  return value === "es" || value === "en";
}

function resolveTemplate(dictionary: TranslationDictionary, key: TranslationKey): string {
  const segments = key.split(".");
  let current: unknown = dictionary;

  for (const segment of segments) {
    if (typeof current !== "object" || current === null) {
      return key;
    }
    current = (current as Record<string, unknown>)[segment];
  }

  return typeof current === "string" ? current : key;
}

function interpolate(template: string, params?: TranslationParams): string {
  if (!params) {
    return template;
  }

  return template.replace(INTERPOLATION_PATTERN, (match, token: string) => {
    if (!Object.hasOwn(params, token)) {
      return match;
    }
    const value = params[token];
    return value === undefined ? match : String(value);
  });
}

export function translate(
  locale: SupportedLocale,
  key: TranslationKey,
  params?: TranslationParams,
): string {
  const dictionary = dictionaries[locale];
  return interpolate(resolveTemplate(dictionary, key), params);
}

export function createTranslator(locale: SupportedLocale = DEFAULT_LOCALE): Translator {
  const dictionary = dictionaries[locale];
  const t: TranslateFn = (key, params) => interpolate(resolveTemplate(dictionary, key), params);

  return Object.assign(t, { locale, dictionary, t });
}
