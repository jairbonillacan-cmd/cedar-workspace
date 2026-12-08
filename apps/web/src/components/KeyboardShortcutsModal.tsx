import type { SupportedLocale } from '@cedar/i18n';
import { Kbd, ModalDialog, cn } from '@cedar/ui';
import { type ReactNode, useId } from 'react';
import { useI18n } from '../lib/i18n';
import './KeyboardShortcutsModal.css';

interface ShortcutRow {
  readonly id: string;
  readonly label: string;
  readonly keys: readonly string[];
  readonly separator?: string;
}

interface ShortcutSection {
  readonly id: 'global' | 'notes' | 'tasks' | 'calendar';
  readonly title: string;
  readonly items: readonly ShortcutRow[];
}

interface ShortcutsCopy {
  readonly title: string;
  readonly description: string;
  readonly closeLabel: string;
  readonly dismissConnector: string;
  readonly dismissSuffix: string;
  readonly sectionGlobal: string;
  readonly sectionNotes: string;
  readonly sectionTasks: string;
  readonly sectionCalendar: string;
  readonly globalSearch: string;
  readonly globalShortcuts: string;
  readonly globalEscape: string;
  readonly notesNewNote: string;
  readonly notesAiQuick: string;
  readonly notesNavigateList: string;
  readonly tasksQuickAdd: string;
  readonly tasksViews: string;
  readonly tasksNavigate: string;
  readonly tasksToggleDone: string;
  readonly calendarToday: string;
  readonly calendarViews: string;
  readonly calendarNewEvent: string;
  readonly calendarPeriod: string;
  readonly calendarNudgeTime: string;
  readonly calendarNudgeDay: string;
  readonly calendarResizeDuration: string;
}

const SHORTCUTS_COPY: Readonly<Record<SupportedLocale, ShortcutsCopy>> = {
  es: {
    title: 'Atajos de teclado',
    description: 'Acciones rápidas disponibles desde el teclado en todo el espacio.',
    closeLabel: 'Cerrar',
    dismissConnector: 'o',
    dismissSuffix: 'para cerrar',
    sectionGlobal: 'Global',
    sectionNotes: 'Notas',
    sectionTasks: 'Tareas',
    sectionCalendar: 'Calendario',
    globalSearch: 'Buscar / Paleta de comandos',
    globalShortcuts: 'Atajos de teclado',
    globalEscape: 'Cerrar panel o cancelar arrastre',
    notesNewNote: 'Nueva nota',
    notesAiQuick: 'Ajuste rápido IA en editor',
    notesNavigateList: 'Navegar lista de notas',
    tasksQuickAdd: 'Nueva tarea rápida',
    tasksViews: 'Lista / Tablero / En mente',
    tasksNavigate: 'Navegar tareas',
    tasksToggleDone: 'Completar tarea seleccionada',
    calendarToday: 'Hoy',
    calendarViews: 'Día / Semana / Agenda',
    calendarNewEvent: 'Nuevo evento',
    calendarPeriod: 'Período anterior / siguiente',
    calendarNudgeTime: 'Mover evento ±15 min',
    calendarNudgeDay: 'Mover evento ±1 día',
    calendarResizeDuration: 'Ajustar duración ±15 min',
  },
  en: {
    title: 'Keyboard shortcuts',
    description: 'Quick keyboard actions available across the workspace.',
    closeLabel: 'Close',
    dismissConnector: 'or',
    dismissSuffix: 'to close',
    sectionGlobal: 'Global',
    sectionNotes: 'Notes',
    sectionTasks: 'Tasks',
    sectionCalendar: 'Calendar',
    globalSearch: 'Search / Command palette',
    globalShortcuts: 'Keyboard shortcuts',
    globalEscape: 'Close panel or cancel drag',
    notesNewNote: 'New note',
    notesAiQuick: 'AI quick action in editor',
    notesNavigateList: 'Navigate notes list',
    tasksQuickAdd: 'Quick-add task',
    tasksViews: 'List / Board / In mind',
    tasksNavigate: 'Navigate tasks',
    tasksToggleDone: 'Toggle selected task',
    calendarToday: 'Today',
    calendarViews: 'Day / Week / Agenda',
    calendarNewEvent: 'New event',
    calendarPeriod: 'Previous / next period',
    calendarNudgeTime: 'Move event ±15 min',
    calendarNudgeDay: 'Move event ±1 day',
    calendarResizeDuration: 'Resize duration ±15 min',
  },
};

function detectApplePlatform(): boolean {
  if (typeof navigator === 'undefined') {
    return false;
  }
  const source = navigator.platform || navigator.userAgent || '';
  return /mac|iphone|ipad|ipod/i.test(source);
}

function buildShortcutSections(copy: ShortcutsCopy, isApple: boolean): readonly ShortcutSection[] {
  return [
    {
      id: 'global',
      title: copy.sectionGlobal,
      items: [
        {
          id: 'global-search',
          label: copy.globalSearch,
          keys: isApple ? ['⌘', 'K'] : ['Ctrl', 'K'],
          separator: isApple ? undefined : '+',
        },
        {
          id: 'global-shortcuts',
          label: copy.globalShortcuts,
          keys: ['?'],
        },
        {
          id: 'global-escape',
          label: copy.globalEscape,
          keys: ['Esc'],
        },
      ],
    },
    {
      id: 'notes',
      title: copy.sectionNotes,
      items: [
        {
          id: 'notes-new',
          label: copy.notesNewNote,
          keys: ['N'],
        },
        {
          id: 'notes-ai-quick',
          label: copy.notesAiQuick,
          keys: isApple ? ['⌥', 'J'] : ['Alt', 'J'],
          separator: isApple ? undefined : '+',
        },
        {
          id: 'notes-navigate',
          label: copy.notesNavigateList,
          keys: ['↑', '↓'],
        },
      ],
    },
    {
      id: 'tasks',
      title: copy.sectionTasks,
      items: [
        {
          id: 'tasks-quick-add',
          label: copy.tasksQuickAdd,
          keys: ['N'],
        },
        {
          id: 'tasks-views',
          label: copy.tasksViews,
          keys: ['1', '2', '3'],
          separator: '/',
        },
        {
          id: 'tasks-navigate',
          label: copy.tasksNavigate,
          keys: ['J', 'K'],
          separator: '/',
        },
        {
          id: 'tasks-toggle-done',
          label: copy.tasksToggleDone,
          keys: ['X'],
        },
      ],
    },
    {
      id: 'calendar',
      title: copy.sectionCalendar,
      items: [
        {
          id: 'calendar-today',
          label: copy.calendarToday,
          keys: ['T'],
        },
        {
          id: 'calendar-views',
          label: copy.calendarViews,
          keys: ['D', 'W', 'A'],
          separator: '/',
        },
        {
          id: 'calendar-new-event',
          label: copy.calendarNewEvent,
          keys: ['C'],
        },
        {
          id: 'calendar-period',
          label: copy.calendarPeriod,
          keys: ['[', ']'],
          separator: '/',
        },
        {
          id: 'calendar-nudge-time',
          label: copy.calendarNudgeTime,
          keys: isApple ? ['⌥', '↑/↓'] : ['Alt', '↑/↓'],
          separator: isApple ? undefined : '+',
        },
        {
          id: 'calendar-nudge-day',
          label: copy.calendarNudgeDay,
          keys: isApple ? ['⌥', '←/→'] : ['Alt', '←/→'],
          separator: isApple ? undefined : '+',
        },
        {
          id: 'calendar-resize-duration',
          label: copy.calendarResizeDuration,
          keys: isApple ? ['⇧', '↑/↓'] : ['Shift', '↑/↓'],
          separator: isApple ? undefined : '+',
        },
      ],
    },
  ];
}

export interface KeyboardShortcutsModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly container?: HTMLElement | null;
  readonly className?: string;
}

export function KeyboardShortcutsModal({
  open,
  onOpenChange,
  container,
  className,
}: KeyboardShortcutsModalProps): ReactNode {
  const { locale } = useI18n();
  const baseId = useId();
  const copy = SHORTCUTS_COPY[locale];
  const isApple = detectApplePlatform();
  const sections = buildShortcutSections(copy, isApple);

  const footer = (
    <p className="cedar-shortcuts-modal__footer-hint">
      <Kbd size="sm">?</Kbd>
      <span>{copy.dismissConnector}</span>
      <Kbd size="sm">Esc</Kbd>
      <span>{copy.dismissSuffix}</span>
    </p>
  );

  return (
    <ModalDialog
      open={open}
      onOpenChange={onOpenChange}
      title={copy.title}
      description={copy.description}
      closeLabel={copy.closeLabel}
      size="md"
      container={container}
      footer={footer}
      className={cn('cedar-shortcuts-modal', className)}
    >
      <div className="cedar-shortcuts-modal__sections" data-testid="keyboard-shortcuts-modal">
        {sections.map((section) => {
          const headingId = `${baseId}-section-${section.id}`;
          return (
            <section
              key={section.id}
              aria-labelledby={headingId}
              className="cedar-shortcuts-modal__section"
            >
              <h3 id={headingId} className="cedar-shortcuts-modal__section-title">
                {section.title}
              </h3>
              <ul className="cedar-shortcuts-modal__list">
                {section.items.map((item) => (
                  <li key={item.id} className="cedar-shortcuts-modal__row">
                    <span className="cedar-shortcuts-modal__label">{item.label}</span>
                    <span className="cedar-shortcuts-modal__keys">
                      <Kbd
                        keys={item.keys}
                        separator={item.separator}
                        size="sm"
                        className="cedar-shortcuts-modal__kbd"
                      />
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </ModalDialog>
  );
}

export default KeyboardShortcutsModal;
