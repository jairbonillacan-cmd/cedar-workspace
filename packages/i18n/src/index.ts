export {
  formatCredits,
  formatDuration,
  formatRelativeDate,
  formatShortDateTime,
  formatStorageBytes,
} from "./format";
export { en } from "./locales/en";
export type { DeepStringRecord, TranslationDictionary } from "./locales/es";
export { es } from "./locales/es";
export type {
  SupportedLocale,
  TranslateFn,
  TranslationKey,
  TranslationParams,
  Translator,
} from "./translator";
export {
  DEFAULT_LOCALE,
  SUPPORTED_LOCALES,
  createTranslator,
  dictionaries,
  isSupportedLocale,
  translate,
} from "./translator";
