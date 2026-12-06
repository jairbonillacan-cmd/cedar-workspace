import type { ReactNode } from 'react';
import { useI18n } from '../lib/i18n';

export interface WorkspacePlaceholderRouteProps {
  readonly section: 'notes' | 'tasks' | 'calendar';
}

export default function WorkspacePlaceholderRoute({
  section,
}: WorkspacePlaceholderRouteProps): ReactNode {
  const { t } = useI18n();

  const copyKeys =
    section === 'notes'
      ? ({
          heading: 'nav.notes',
          emptyTitle: 'notes.emptyTitle',
          emptyBody: 'notes.emptyBody',
        } as const)
      : section === 'tasks'
        ? ({
            heading: 'nav.tasks',
            emptyTitle: 'tasks.emptyTitle',
            emptyBody: 'tasks.emptyBody',
          } as const)
        : ({
            heading: 'nav.calendar',
            emptyTitle: 'calendar.emptyTitle',
            emptyBody: 'calendar.emptyBody',
          } as const);

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-3 rounded-[20px] border border-border-subtle bg-surface p-6">
      <h1 className="text-[1.375rem] font-medium leading-[1.75rem] tracking-[var(--tracking-normal)] text-ink">
        {t(copyKeys.heading)}
      </h1>
      <p className="text-[0.9375rem] font-medium text-ink">{t(copyKeys.emptyTitle)}</p>
      <p className="text-[0.8125rem] text-ink-secondary">{t(copyKeys.emptyBody)}</p>
    </section>
  );
}
