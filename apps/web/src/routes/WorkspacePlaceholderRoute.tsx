import type { ReactNode } from 'react';
import { useI18n } from '../lib/i18n';

export interface WorkspacePlaceholderRouteProps {
  readonly section: 'notes' | 'tasks' | 'calendar';
}

export default function WorkspacePlaceholderRoute({
  section,
}: WorkspacePlaceholderRouteProps): ReactNode {
  const { t } = useI18n();

  const headingKey =
    section === 'notes' ? 'nav.notes' : section === 'tasks' ? 'nav.tasks' : 'nav.calendar';

  return (
    <section className="mx-auto flex w-full max-w-3xl flex-col gap-4 rounded-[20px] border border-border-subtle bg-surface p-6">
      <h1 className="text-[1.375rem] font-medium leading-[1.75rem] tracking-[-0.015em] text-ink">
        {t(headingKey)}
      </h1>
      <p className="text-[0.9375rem] text-ink-secondary">
        {section === 'notes' ? t('notes.emptyBody') : t('notes.emptyTitle')}
      </p>
    </section>
  );
}
