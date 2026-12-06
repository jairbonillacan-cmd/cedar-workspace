import { DEFAULT_LOCALE, type SupportedLocale } from "./translator";

const STORAGE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;
const MS_PER_DAY = 86_400_000;
const DATE_ONLY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseDateInput(input: string | Date): Date {
  if (input instanceof Date) {
    return input;
  }

  const match = DATE_ONLY_PATTERN.exec(input.trim());
  if (match) {
    const year = Number(match[1]);
    const month = Number(match[2]);
    const day = Number(match[3]);
    return new Date(year, month - 1, day);
  }

  return new Date(input);
}

function toLocalDayUtcMs(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
}

export function formatCredits(count: number, locale: SupportedLocale = DEFAULT_LOCALE): string {
  const safeCount = Number.isFinite(count) && count !== 0 ? count : 0;
  const formattedNumber = new Intl.NumberFormat(locale, {
    maximumFractionDigits: 1,
  }).format(safeCount);
  const category = new Intl.PluralRules(locale).select(safeCount);
  const unit =
    locale === "es"
      ? category === "one"
        ? "crédito"
        : "créditos"
      : category === "one"
        ? "credit"
        : "credits";

  return `${formattedNumber} ${unit}`;
}

export function formatStorageBytes(
  bytes: number,
  locale: SupportedLocale = DEFAULT_LOCALE,
): string {
  const safeBytes = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;

  let value = safeBytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < STORAGE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  if (unitIndex > 0 && unitIndex < STORAGE_UNITS.length - 1 && Math.round(value) >= 1024) {
    value /= 1024;
    unitIndex += 1;
  }

  const unit = STORAGE_UNITS[unitIndex] ?? "B";
  const maximumFractionDigits = unitIndex === 0 || value >= 100 ? 0 : 1;
  const formattedNumber = new Intl.NumberFormat(locale, {
    maximumFractionDigits,
  }).format(unitIndex === 0 ? Math.floor(value) : value);

  return `${formattedNumber} ${unit}`;
}

export function formatDuration(seconds: number): string {
  const safeSeconds = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const minutes = Math.floor(safeSeconds / 60);
  const remainingSeconds = safeSeconds % 60;

  return `${String(minutes).padStart(2, "0")}:${String(remainingSeconds).padStart(2, "0")}`;
}

export function formatRelativeDate(
  isoDate: string | Date,
  locale: SupportedLocale = DEFAULT_LOCALE,
  now: Date = new Date(),
): string {
  const date = parseDateInput(isoDate);
  if (Number.isNaN(date.getTime()) || Number.isNaN(now.getTime())) {
    return "";
  }

  const diffDays = Math.round((toLocalDayUtcMs(date) - toLocalDayUtcMs(now)) / MS_PER_DAY);
  const formatter = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const absDays = Math.abs(diffDays);

  if (absDays < 7) {
    return formatter.format(diffDays, "day");
  }
  if (absDays < 30) {
    return formatter.format(Math.round(diffDays / 7), "week");
  }
  if (absDays < 365) {
    return formatter.format(Math.round(diffDays / 30), "month");
  }

  return formatter.format(Math.round(diffDays / 365), "year");
}

export function formatShortDateTime(
  isoDate: string | Date,
  locale: SupportedLocale = DEFAULT_LOCALE,
  timeZone?: string,
): string {
  const date = isoDate instanceof Date ? isoDate : new Date(isoDate);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  const options: Intl.DateTimeFormatOptions = {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(timeZone !== undefined ? { timeZone } : {}),
  };

  return new Intl.DateTimeFormat(locale, options).format(date);
}
