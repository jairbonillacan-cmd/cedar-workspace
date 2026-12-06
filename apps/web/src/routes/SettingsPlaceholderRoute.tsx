import type { ThemeMode } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import type { ReactNode } from 'react';
import { useI18n } from '../lib/i18n';
import { useTheme } from '../lib/theme';

const THEME_OPTIONS: readonly {
  readonly value: ThemeMode;
  readonly labelKey: 'settings.themeLight' | 'settings.themeDarkOled' | 'settings.themeSystem';
}[] = [
  { value: 'light', labelKey: 'settings.themeLight' },
  { value: 'dark', labelKey: 'settings.themeDarkOled' },
  { value: 'system', labelKey: 'settings.themeSystem' },
];

const LOCALE_LABELS: Readonly<Record<SupportedLocale, string>> = {
  es: 'Español',
  en: 'English',
};

export default function SettingsPlaceholderRoute(): ReactNode {
  const { mode, setMode } = useTheme();
  const { locale, setLocale, supportedLocales, t } = useI18n();

  return (
    <section className="mx-auto flex w-full max-w-2xl flex-col gap-6 rounded-[20px] border border-border-subtle bg-surface p-6">
      <h1 className="text-[1.375rem] font-medium leading-[1.75rem] tracking-[-0.015em] text-ink">
        {t('settings.title')}
      </h1>

      <fieldset className="m-0 flex flex-col gap-3 border-0 p-0">
        <legend className="mb-3 text-[0.9375rem] font-medium text-ink">
          {t('settings.appearance')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {THEME_OPTIONS.map((option) => {
            const active = mode === option.value;
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => setMode(option.value)}
                className={
                  active
                    ? 'inline-flex h-9 items-center rounded-[10px] bg-action-primary px-3.5 text-[0.8125rem] font-medium text-on-action-primary transition-[background-color,color,transform] duration-150 active:scale-[0.97]'
                    : 'inline-flex h-9 items-center rounded-[10px] border border-border-subtle bg-surface-subtle px-3.5 text-[0.8125rem] font-medium text-ink-secondary transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-ink active:scale-[0.97]'
                }
              >
                {t(option.labelKey)}
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-3 border-0 border-t border-border-subtle p-0 pt-5">
        <legend className="mb-3 text-[0.9375rem] font-medium text-ink">
          {t('settings.language')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {supportedLocales.map((code) => {
            const active = locale === code;
            return (
              <button
                key={code}
                type="button"
                aria-pressed={active}
                onClick={() => setLocale(code)}
                className={
                  active
                    ? 'inline-flex h-9 items-center rounded-[10px] bg-action-primary px-3.5 text-[0.8125rem] font-medium text-on-action-primary transition-[background-color,color,transform] duration-150 active:scale-[0.97]'
                    : 'inline-flex h-9 items-center rounded-[10px] border border-border-subtle bg-surface-subtle px-3.5 text-[0.8125rem] font-medium text-ink-secondary transition-[background-color,color,transform] duration-150 hover:bg-surface-hover hover:text-ink active:scale-[0.97]'
                }
              >
                {LOCALE_LABELS[code]}
              </button>
            );
          })}
        </div>
      </fieldset>
    </section>
  );
}
