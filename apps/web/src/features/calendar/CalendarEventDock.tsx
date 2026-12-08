import {
  BottomSheetBody,
  BottomSheetClose,
  BottomSheetContent,
  BottomSheetHeader,
  BottomSheetRoot,
  BottomSheetTitle,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@cedar/ui';
import { ArrowUpRight, Calendar as CalendarIcon, Check, MapPin, Trash2, X } from 'lucide-react';
import { AnimatePresence, LayoutGroup, useReducedMotionConfig } from 'motion/react';
import * as m from 'motion/react-m';
import {
  type FormEvent,
  type ReactNode,
  type RefObject,
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { RadialReveal, SelectionPill } from '../../components/morph';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import { type RouterContextValue, useRouter } from '../../lib/router';
import {
  CalendarPickerSurface,
  DatePickerPopover,
  TimePickerPopover,
} from '../notes/DateTimePickers';
import {
  type CalendarTaskEntry,
  DURATION_OPTIONS,
  type DockState,
  EVENT_TONES,
  type EventDraft,
  formatCompactDateLabel,
  formatDurationChip,
} from './calendar-format';
import {
  type CalendarEventTone,
  type CreateWorkspaceEventInput,
  type UpdateWorkspaceEventPatch,
  type WorkspaceCalendarEvent,
  clampHour,
  formatEventTime24,
  isAllDayEvent,
  parseLocalDateIso,
  snapMinuteToQuarter,
  toLocalDateIso,
} from './useWorkspaceEvents';

function isCoarsePointerDevice(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(pointer: coarse)').matches;
}

function useOptionalRouter(): RouterContextValue | null {
  try {
    return useRouter();
  } catch {
    return null;
  }
}

interface IsoDatePickerPopoverProps {
  readonly value: string;
  readonly todayIso: string;
  readonly locale: 'es' | 'en';
  readonly onChange: (nextDateIso: string) => void;
}

function IsoDatePickerPopover({
  value,
  todayIso,
  locale,
  onChange,
}: IsoDatePickerPopoverProps): ReactNode {
  const [open, setOpen] = useState(false);
  const selectedDate = useMemo(() => parseLocalDateIso(value), [value]);
  const todayDate = useMemo(() => parseLocalDateIso(todayIso) ?? new Date(), [todayIso]);

  const labels =
    locale === 'en'
      ? {
          dateLabel: 'Date',
          dialogLabel: 'Select date',
        }
      : {
          dateLabel: 'Fecha',
          dialogLabel: 'Seleccionar fecha',
        };

  const friendlyValue = formatCompactDateLabel(value, todayIso, locale);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-selected="true"
          data-date={value}
          aria-label={`${labels.dateLabel}: ${friendlyValue}`}
          className="cedar-cal-dock__tile cedar-pressable"
        >
          <CalendarIcon size={14} strokeWidth={1.5} aria-hidden="true" />
          <span className="cedar-tabular">{friendlyValue}</span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="end"
        sideOffset={8}
        width="auto"
        compact
        aria-label={labels.dialogLabel}
        className="cedar-date-popover cedar-cal-dock-popover"
      >
        <CalendarPickerSurface
          key={open ? `${value}-open` : 'closed'}
          selectedDate={selectedDate}
          today={todayDate}
          locale={locale}
          onSelectDate={(date) => {
            onChange(toLocalDateIso(date));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}

interface DockCopy {
  readonly createHeading: string;
  readonly editHeading: string;
  readonly taskHeading: string;
  readonly close: string;
  readonly titlePlaceholder: string;
  readonly locationPlaceholder: string;
  readonly notesPlaceholder: string;
  readonly scheduleCaption: string;
  readonly allDayLabel: string;
  readonly anytimeLabel: string;
  readonly durationCaption: string;
  readonly toneCaption: string;
  readonly createAction: string;
  readonly saveAction: string;
  readonly deleteAction: string;
  readonly deleteEvent: string;
  readonly taskBadge: string;
  readonly openTaskAction: string;
  readonly markDone: string;
  readonly markPending: string;
  readonly toneLabels: Record<CalendarEventTone, string>;
}

function buildDockCopy(locale: 'es' | 'en'): DockCopy {
  if (locale === 'en') {
    return {
      createHeading: 'Create event',
      editHeading: 'Edit event',
      taskHeading: 'Scheduled task',
      close: 'Close',
      titlePlaceholder: 'Title',
      locationPlaceholder: 'Location',
      notesPlaceholder: 'Notes',
      scheduleCaption: 'Schedule',
      allDayLabel: 'All day',
      anytimeLabel: 'Anytime',
      durationCaption: 'Duration',
      toneCaption: 'Color',
      createAction: 'Create',
      saveAction: 'Save',
      deleteAction: 'Delete',
      deleteEvent: 'Delete event',
      taskBadge: 'Task',
      openTaskAction: 'Open task',
      markDone: 'Mark as done',
      markPending: 'Mark as pending',
      toneLabels: {
        accent: 'Accent',
        neutral: 'Graphite',
        success: 'Emerald',
        warning: 'Amber',
        danger: 'Crimson',
      },
    };
  }
  return {
    createHeading: 'Crear evento',
    editHeading: 'Editar evento',
    taskHeading: 'Tarea programada',
    close: 'Cerrar',
    titlePlaceholder: 'Título',
    locationPlaceholder: 'Ubicación',
    notesPlaceholder: 'Notas',
    scheduleCaption: 'Horario',
    allDayLabel: 'Todo el día',
    anytimeLabel: 'Sin hora',
    durationCaption: 'Duración',
    toneCaption: 'Tono',
    createAction: 'Crear',
    saveAction: 'Guardar',
    deleteAction: 'Eliminar',
    deleteEvent: 'Eliminar evento',
    taskBadge: 'Tarea',
    openTaskAction: 'Abrir tarea',
    markDone: 'Marcar como hecha',
    markPending: 'Marcar como pendiente',
    toneLabels: {
      accent: 'Acento',
      neutral: 'Grafito',
      success: 'Esmeralda',
      warning: 'Ámbar',
      danger: 'Carmesí',
    },
  };
}

function buildInitialDraft(
  dock: NonNullable<DockState>,
  editingEvent: WorkspaceCalendarEvent | null,
  todayIso: string,
): EventDraft {
  if (dock.mode === 'edit' && editingEvent) {
    const allDay = isAllDayEvent(editingEvent);
    return {
      title: editingEvent.title,
      dateIso: editingEvent.dateIso,
      startHour: allDay ? 9 : editingEvent.startHour,
      startMinute: allDay ? 0 : editingEvent.startMinute,
      durationMinutes: allDay ? 60 : editingEvent.durationMinutes,
      allDay,
      location: editingEvent.location ?? '',
      notes: editingEvent.notes ?? '',
      colorTone: editingEvent.colorTone ?? 'accent',
    };
  }

  if (dock.mode === 'create') {
    return {
      title: '',
      dateIso: dock.dateIso,
      startHour: clampHour(dock.startHour),
      startMinute: dock.startMinute,
      durationMinutes: 60,
      allDay: false,
      location: '',
      notes: '',
      colorTone: 'accent',
    };
  }

  return {
    title: '',
    dateIso: todayIso,
    startHour: 9,
    startMinute: 0,
    durationMinutes: 60,
    allDay: false,
    location: '',
    notes: '',
    colorTone: 'accent',
  };
}

interface CalendarEventFormBodyProps {
  readonly mode: 'create' | 'edit';
  readonly eventId: string | null;
  readonly initialDraft: EventDraft;
  readonly todayIso: string;
  readonly locale: 'es' | 'en';
  readonly copy: DockCopy;
  readonly titleInputRef: RefObject<HTMLInputElement | null>;
  readonly onCreateEvent: (input: CreateWorkspaceEventInput) => void;
  readonly onUpdateEvent: (eventId: string, patch: UpdateWorkspaceEventPatch) => void;
  readonly onDeleteEvent: (eventId: string) => void;
  readonly onClose: () => void;
}

/**
 * Isolated form body owning the local `draft` state so typing title, location,
 * or notes NEVER triggers a re-render of the 7-day calendar grid.
 */
function CalendarEventFormBody({
  mode,
  eventId,
  initialDraft,
  todayIso,
  locale,
  copy,
  titleInputRef,
  onCreateEvent,
  onUpdateEvent,
  onDeleteEvent,
  onClose,
}: CalendarEventFormBodyProps): ReactNode {
  const [draft, setDraft] = useState<EventDraft>(initialDraft);
  const durationGroupId = useId();

  useEffect(() => {
    if (isCoarsePointerDevice()) {
      return undefined;
    }
    const frameId = window.requestAnimationFrame(() => {
      titleInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [titleInputRef]);

  const handleTimePickerChange = useCallback((nextTime: string) => {
    const match = /^(\d{1,2}):(\d{2})$/.exec(nextTime.trim());
    if (!match) {
      return;
    }
    const nextHour = clampHour(Number(match[1]));
    const nextMinute = snapMinuteToQuarter(Number(match[2]));
    setDraft((prev) => ({ ...prev, startHour: nextHour, startMinute: nextMinute }));
  }, []);

  const handleSubmit = useCallback(
    (formEvent: FormEvent<HTMLFormElement>) => {
      formEvent.preventDefault();
      const cleanTitle = draft.title.trim();
      if (!cleanTitle) {
        return;
      }

      if (mode === 'edit' && eventId) {
        onUpdateEvent(eventId, {
          title: cleanTitle,
          dateIso: draft.dateIso,
          startHour: draft.allDay ? 0 : draft.startHour,
          startMinute: draft.allDay ? 0 : draft.startMinute,
          durationMinutes: draft.allDay ? 1440 : draft.durationMinutes,
          allDay: draft.allDay,
          location: draft.location.trim() || null,
          notes: draft.notes.trim() || null,
          colorTone: draft.colorTone,
        });
      } else {
        onCreateEvent({
          title: cleanTitle,
          dateIso: draft.dateIso,
          startHour: draft.allDay ? 0 : draft.startHour,
          startMinute: draft.allDay ? 0 : draft.startMinute,
          durationMinutes: draft.allDay ? 1440 : draft.durationMinutes,
          allDay: draft.allDay,
          location: draft.location.trim() || null,
          notes: draft.notes.trim() || null,
          colorTone: draft.colorTone,
        });
      }

      onClose();
    },
    [draft, eventId, mode, onClose, onCreateEvent, onUpdateEvent],
  );

  return (
    <form className="cedar-cal-dock__form" onSubmit={handleSubmit}>
      <div className="cedar-cal-dock__body cedar-scroll-contain">
        <div className="cedar-cal-dock__stack">
          <input
            ref={titleInputRef}
            type="text"
            autoComplete="off"
            enterKeyHint="next"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={draft.title}
            onChange={(event) => {
              const nextVal = event.currentTarget.value;
              setDraft((prev) => ({ ...prev, title: nextVal }));
            }}
            className="cedar-cal-dock__input cedar-cal-dock__input--title"
          />

          <div className="cedar-cal-dock__inline-row">
            <MapPin size={14} strokeWidth={1.5} aria-hidden="true" />
            <input
              type="text"
              autoComplete="off"
              enterKeyHint="done"
              aria-label={copy.locationPlaceholder}
              placeholder={copy.locationPlaceholder}
              value={draft.location}
              onChange={(event) => {
                const nextVal = event.currentTarget.value;
                setDraft((prev) => ({ ...prev, location: nextVal }));
              }}
              className="cedar-cal-dock__inline-input"
            />
          </div>
        </div>

        <div className="cedar-cal-dock__section">
          <div className="cedar-cal-dock__section-head">
            <span className="cedar-cal-dock__caption">{copy.scheduleCaption}</span>
            <button
              type="button"
              role="switch"
              aria-checked={draft.allDay}
              className="cedar-cal-dock__allday-switch cedar-pressable"
              onClick={() => setDraft((prev) => ({ ...prev, allDay: !prev.allDay }))}
            >
              <span className="cedar-cal-dock__allday-label">{copy.allDayLabel}</span>
              <span
                className="cedar-cal-dock__switch-track"
                data-checked={draft.allDay ? 'true' : undefined}
                aria-hidden="true"
              >
                <span className="cedar-cal-dock__switch-thumb" />
              </span>
            </button>
          </div>
          <div
            className="cedar-cal-dock__tile-grid"
            data-single={draft.allDay ? 'true' : undefined}
          >
            <IsoDatePickerPopover
              value={draft.dateIso}
              todayIso={todayIso}
              locale={locale}
              onChange={(nextIso) => setDraft((prev) => ({ ...prev, dateIso: nextIso }))}
            />
            {!draft.allDay ? (
              <TimePickerPopover
                value={formatEventTime24(draft.startHour, draft.startMinute)}
                onChange={handleTimePickerChange}
                locale={locale}
                align="end"
                className="cedar-cal-dock__tile"
              />
            ) : null}
          </div>
        </div>

        {!draft.allDay ? (
          <div className="cedar-cal-dock__section">
            <span className="cedar-cal-dock__caption">{copy.durationCaption}</span>
            <LayoutGroup id={durationGroupId}>
              <div className="cedar-cal-dock__chips">
                {DURATION_OPTIONS.map((minutes) => {
                  const active = draft.durationMinutes === minutes;
                  return (
                    <button
                      key={minutes}
                      type="button"
                      aria-pressed={active}
                      data-selected={active ? 'true' : undefined}
                      className="cedar-cal-dock__chip cedar-tabular cedar-pressable"
                      onClick={() => setDraft((prev) => ({ ...prev, durationMinutes: minutes }))}
                    >
                      {active ? <SelectionPill layoutId="cal-dur-pill" radius={999} /> : null}
                      <span>{formatDurationChip(minutes)}</span>
                    </button>
                  );
                })}
              </div>
            </LayoutGroup>
          </div>
        ) : null}

        <div className="cedar-cal-dock__section">
          <span className="cedar-cal-dock__caption">{copy.toneCaption}</span>
          <fieldset className="cedar-cal-dock__tones" aria-label={copy.toneCaption}>
            {EVENT_TONES.map((tone) => {
              const active = draft.colorTone === tone;
              return (
                <button
                  key={tone}
                  type="button"
                  aria-label={copy.toneLabels[tone]}
                  aria-pressed={active}
                  data-tone={tone}
                  data-selected={active ? 'true' : undefined}
                  className="cedar-cal-dock__tone-btn cedar-pressable"
                  onClick={() => setDraft((prev) => ({ ...prev, colorTone: tone }))}
                >
                  <span className="cedar-cal-dock__tone-dot" data-tone={tone} aria-hidden="true">
                    {active ? <Check size={10} strokeWidth={2.2} /> : null}
                  </span>
                </button>
              );
            })}
          </fieldset>
        </div>

        <textarea
          rows={3}
          autoComplete="off"
          aria-label={copy.notesPlaceholder}
          placeholder={copy.notesPlaceholder}
          value={draft.notes}
          onChange={(event) => {
            const nextVal = event.currentTarget.value;
            setDraft((prev) => ({ ...prev, notes: nextVal }));
          }}
          className="cedar-cal-dock__input cedar-cal-dock__input--notes"
        />
      </div>

      <div className="cedar-cal-dock__footer">
        {mode === 'edit' && eventId ? (
          <button
            type="button"
            aria-label={copy.deleteEvent}
            className="cedar-cal-dock__delete cedar-pressable"
            onClick={() => onDeleteEvent(eventId)}
          >
            <Trash2 size={14} strokeWidth={1.5} aria-hidden="true" />
            <span>{copy.deleteAction}</span>
          </button>
        ) : (
          <span />
        )}

        <button
          type="submit"
          disabled={!draft.title.trim()}
          className="cedar-cal-dock__submit cedar-pressable"
        >
          {mode === 'edit' ? copy.saveAction : copy.createAction}
        </button>
      </div>
    </form>
  );
}

export interface TaskReschedulePatch {
  readonly dueLabel?: string | null;
  readonly dueTime?: string | null;
}

interface CalendarTaskDockBodyProps {
  readonly activeTask: CalendarTaskEntry;
  readonly locale: 'es' | 'en';
  readonly copy: DockCopy;
  readonly onToggleTaskDone: (taskId: string) => void;
  readonly onRescheduleTask: (taskId: string, patch: TaskReschedulePatch) => void;
  readonly onClose: () => void;
}

function CalendarTaskDockBody({
  activeTask,
  locale,
  copy,
  onToggleTaskDone,
  onRescheduleTask,
  onClose,
}: CalendarTaskDockBodyProps): ReactNode {
  const router = useOptionalRouter();

  const handleOpenTask = useCallback(() => {
    onClose();
    if (router) {
      router.push('/tasks', { query: { task: activeTask.id } });
    } else if (typeof window !== 'undefined') {
      window.location.assign(`/tasks?task=${encodeURIComponent(activeTask.id)}`);
    }
  }, [activeTask.id, onClose, router]);

  return (
    <div className="cedar-cal-dock__body cedar-scroll-contain">
      <p className="cedar-cal-dock__task-title">{activeTask.task.title}</p>
      {activeTask.task.description ? (
        <p className="cedar-cal-dock__task-desc">{activeTask.task.description}</p>
      ) : null}

      <div className="cedar-cal-dock__section">
        <span className="cedar-cal-dock__caption">{copy.scheduleCaption}</span>
        <div className="cedar-cal-dock__tile-grid">
          <DatePickerPopover
            value={activeTask.task.dueLabel ?? ''}
            onChange={(nextLabel) => {
              const cleaned = nextLabel.trim() || null;
              onRescheduleTask(activeTask.id, { dueLabel: cleaned });
              if (cleaned === null) {
                onClose();
              }
            }}
            locale={locale}
            align="end"
            className="cedar-cal-dock__tile"
          />
          <TimePickerPopover
            value={activeTask.task.dueTime ?? ''}
            onChange={(nextTime) => {
              onRescheduleTask(activeTask.id, { dueTime: nextTime.trim() || null });
            }}
            locale={locale}
            placeholder={copy.anytimeLabel}
            ariaLabel={
              activeTask.task.dueTime
                ? `${locale === 'en' ? 'Time' : 'Hora'}: ${activeTask.task.dueTime}`
                : copy.anytimeLabel
            }
            align="end"
            className="cedar-cal-dock__tile"
          />
        </div>
      </div>

      <div className="cedar-cal-dock__footer">
        <button
          type="button"
          className="cedar-cal-dock__secondary cedar-pressable"
          onClick={handleOpenTask}
        >
          <span>{copy.openTaskAction}</span>
          <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
        </button>

        <button
          type="button"
          className="cedar-cal-dock__submit cedar-pressable"
          onClick={() => onToggleTaskDone(activeTask.id)}
        >
          {activeTask.task.status === 'done' ? copy.markPending : copy.markDone}
        </button>
      </div>
    </div>
  );
}

export interface CalendarEventDockProps {
  readonly dock: DockState;
  readonly editingEvent: WorkspaceCalendarEvent | null;
  readonly activeTask: CalendarTaskEntry | null;
  readonly todayIso: string;
  readonly locale: 'es' | 'en';
  readonly isNarrowViewport: boolean;
  readonly onClose: () => void;
  readonly onCreateEvent: (input: CreateWorkspaceEventInput) => void;
  readonly onUpdateEvent: (eventId: string, patch: UpdateWorkspaceEventPatch) => void;
  readonly onDeleteEvent: (eventId: string) => void;
  readonly onToggleTaskDone: (taskId: string) => void;
  readonly onRescheduleTask: (taskId: string, patch: TaskReschedulePatch) => void;
}

export const CalendarEventDock = memo(function CalendarEventDock({
  dock,
  editingEvent,
  activeTask,
  todayIso,
  locale,
  isNarrowViewport,
  onClose,
  onCreateEvent,
  onUpdateEvent,
  onDeleteEvent,
  onToggleTaskDone,
  onRescheduleTask,
}: CalendarEventDockProps): ReactNode {
  const copy = useMemo(() => buildDockCopy(locale), [locale]);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const taskHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const reduceMotionConfig = useReducedMotionConfig();
  const isReducedMotion =
    Boolean(reduceMotionConfig) ||
    (typeof document !== 'undefined' && document.documentElement.dataset.reduceMotion === 'true');

  // Escape closes inline desktop dock (BottomSheet handles its own Escape on narrow viewports)
  useEffect(() => {
    if (dock === null || isNarrowViewport || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event)) {
          return;
        }
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [dock, isNarrowViewport, onClose]);

  // Focus task heading when opening task dock
  useEffect(() => {
    if (dock?.mode === 'task' && activeTask) {
      const frameId = window.requestAnimationFrame(() => {
        taskHeadingRef.current?.focus();
      });
      return () => window.cancelAnimationFrame(frameId);
    }
    return undefined;
  }, [activeTask, dock]);

  const isTaskMode = dock?.mode === 'task' && activeTask !== null;
  const dockHeading = isTaskMode
    ? copy.taskHeading
    : dock?.mode === 'edit'
      ? copy.editHeading
      : copy.createHeading;

  const formKey =
    dock === null
      ? 'closed'
      : dock.mode === 'edit'
        ? editingEvent
          ? `edit-${dock.eventId}-${editingEvent.dateIso}-${editingEvent.startHour}-${editingEvent.startMinute}-${editingEvent.durationMinutes}`
          : `edit-${dock.eventId}`
        : dock.mode === 'create'
          ? `create-${dock.dateIso}-${dock.startHour}-${dock.startMinute}`
          : `task-${dock.taskId}`;

  const initialDraft = useMemo(
    () => (dock ? buildInitialDraft(dock, editingEvent, todayIso) : null),
    [dock, editingEvent, todayIso],
  );

  const dockContentBody =
    dock === null ? null : isTaskMode && activeTask ? (
      <CalendarTaskDockBody
        activeTask={activeTask}
        locale={locale}
        copy={copy}
        onToggleTaskDone={onToggleTaskDone}
        onRescheduleTask={onRescheduleTask}
        onClose={onClose}
      />
    ) : initialDraft ? (
      <CalendarEventFormBody
        key={formKey}
        mode={dock.mode === 'edit' ? 'edit' : 'create'}
        eventId={dock.mode === 'edit' ? dock.eventId : null}
        initialDraft={initialDraft}
        todayIso={todayIso}
        locale={locale}
        copy={copy}
        titleInputRef={titleInputRef}
        onCreateEvent={onCreateEvent}
        onUpdateEvent={onUpdateEvent}
        onDeleteEvent={onDeleteEvent}
        onClose={onClose}
      />
    ) : null;

  // Mobile / Narrow Viewports (< 60rem): render inside @cedar/ui BottomSheet
  // (provides backdrop scrim, focus trap, Escape dismiss, and drag-to-dismiss)
  if (isNarrowViewport) {
    return (
      <BottomSheetRoot
        open={dock !== null}
        onOpenChange={(open) => {
          if (!open) {
            onClose();
          }
        }}
      >
        <BottomSheetContent
          className="cedar-cal-sheet"
          data-testid="calendar-event-dock"
          onSwipeDismiss={onClose}
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            window.requestAnimationFrame(() => {
              if (dock?.mode === 'task' || isCoarsePointerDevice()) {
                taskHeadingRef.current?.focus();
              } else {
                titleInputRef.current?.focus();
              }
            });
          }}
          onCloseAutoFocus={(event) => {
            // Focus restoration is coordinated centrally by CalendarWorkspace.closeDock
            event.preventDefault();
          }}
        >
          <BottomSheetHeader className="cedar-cal-sheet__header">
            <div className="cedar-sheet-heading-group">
              {isTaskMode ? (
                <span className="cedar-cal-dock__task-pill">{copy.taskBadge}</span>
              ) : null}
              <BottomSheetTitle
                ref={taskHeadingRef}
                tabIndex={-1}
                className="cedar-cal-dock__title"
              >
                {dockHeading}
              </BottomSheetTitle>
            </div>
            <BottomSheetClose asChild>
              <button type="button" className="cedar-sheet-close" aria-label={copy.close}>
                <X size={18} strokeWidth={1.5} aria-hidden="true" />
              </button>
            </BottomSheetClose>
          </BottomSheetHeader>
          <BottomSheetBody className="cedar-cal-sheet__body">{dockContentBody}</BottomSheetBody>
        </BottomSheetContent>
      </BottomSheetRoot>
    );
  }

  // Desktop (>= 60rem): GPU-only opacity + translateX(16px -> 0) slide via AnimatePresence
  return (
    <AnimatePresence initial={false}>
      {dock !== null ? (
        <m.aside
          key="calendar-desktop-dock"
          aria-label={dockHeading}
          className="cedar-cal-layout__dock"
          data-open="true"
          initial={isReducedMotion ? { opacity: 0 } : { opacity: 0, x: 16 }}
          animate={
            isReducedMotion
              ? { opacity: 1, transition: { duration: 0.12 } }
              : {
                  opacity: 1,
                  x: 0,
                  transition: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
                }
          }
          exit={
            isReducedMotion
              ? { opacity: 0, transition: { duration: 0.1 } }
              : {
                  opacity: 0,
                  x: 16,
                  transition: { duration: 0.16, ease: [0.4, 0, 1, 1] },
                }
          }
        >
          <div className="cedar-cal-dock" data-testid="calendar-event-dock">
            <RadialReveal delay={0.04} origin="top-right" />
            <section aria-label={dockHeading} className="cedar-cal-dock__panel">
              <header className="cedar-cal-dock__header cedar-cal-dock__header-card">
                <div className="cedar-cal-dock__top-bar">
                  <button
                    type="button"
                    aria-label={copy.close}
                    className="cedar-cal-dock__close cedar-pressable"
                    onClick={onClose}
                  >
                    <X size={16} strokeWidth={1.6} aria-hidden="true" />
                  </button>
                  {isTaskMode ? (
                    <span className="cedar-cal-dock__task-pill">{copy.taskBadge}</span>
                  ) : null}
                </div>
                <h2
                  ref={taskHeadingRef}
                  tabIndex={isTaskMode ? -1 : undefined}
                  className="cedar-cal-dock__title"
                >
                  {dockHeading}
                </h2>
              </header>

              {dockContentBody}
            </section>
          </div>
        </m.aside>
      ) : null}
    </AnimatePresence>
  );
});
