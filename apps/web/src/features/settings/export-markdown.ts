import type {
  AccountExportBundle,
  CalendarEvent,
  InMindItem,
  InMindStatus,
  Note,
  Task,
  TaskPriority,
} from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import type { SyncEngine } from '@cedar/sync-core';
import { isRecord, resolveLocalTimezone } from '../../lib/runtime-utils';

const LOCAL_TASKS_STORAGE_KEY = 'cedar-workspace-tasks-v1:local';
const LOCAL_EVENTS_STORAGE_KEY = 'cedar-workspace-events-v1:local';
const LOCAL_IN_MIND_STORAGE_KEY = 'cedar-workspace-inmind-v1:local';

export interface MarkdownExportNote {
  readonly title: string | null;
  readonly body: string;
  readonly transcript: string | null;
  readonly tagSlugs: readonly string[];
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MarkdownExportSubtask {
  readonly title: string;
  readonly completed: boolean;
}

export interface MarkdownExportTask {
  readonly title: string;
  readonly status:
    | 'todo'
    | 'pending'
    | 'in_progress'
    | 'done'
    | 'archived'
    | 'proposed'
    | 'dismissed';
  readonly priority: TaskPriority | null;
  readonly dueText: string | null;
  readonly description: string | null;
  readonly subtasks: readonly MarkdownExportSubtask[];
}

export interface MarkdownExportEvent {
  readonly title: string;
  readonly dateTimeText: string;
  readonly location: string | null;
  readonly recurrenceRule: string | null;
  readonly notes: string | null;
}

export interface MarkdownExportInMind {
  readonly title: string;
  readonly context: string | null;
  readonly status: InMindStatus;
}

export interface MarkdownExportDocument {
  readonly exportedAt: string;
  readonly timezone: string;
  readonly notes: readonly MarkdownExportNote[];
  readonly tasks: readonly MarkdownExportTask[];
  readonly events: readonly MarkdownExportEvent[];
  readonly inMindItems: readonly MarkdownExportInMind[];
}

interface MarkdownCopy {
  readonly dateLabel: string;
  readonly timezoneLabel: string;
  readonly notesHeading: string;
  readonly tasksHeading: string;
  readonly eventsHeading: string;
  readonly inMindHeading: string;
  readonly emptyNotes: string;
  readonly emptyTasks: string;
  readonly emptyEvents: string;
  readonly emptyInMind: string;
  readonly untitledNote: string;
  readonly tagsLabel: string;
  readonly createdLabel: string;
  readonly updatedLabel: string;
  readonly pinnedFlag: string;
  readonly archivedFlag: string;
  readonly transcriptHeading: string;
  readonly priorityLabel: string;
  readonly dueLabel: string;
  readonly inProgressLabel: string;
  readonly allDayLabel: string;
  readonly locationLabel: string;
  readonly recurrenceLabel: string;
  readonly notesFieldLabel: string;
  readonly priorities: Readonly<Record<TaskPriority, string>>;
  readonly inMindStatuses: Readonly<Record<InMindStatus, string>>;
}

const MARKDOWN_COPY: Readonly<Record<SupportedLocale, MarkdownCopy>> = {
  es: {
    dateLabel: 'Fecha',
    timezoneLabel: 'Zona horaria',
    notesHeading: 'Notas',
    tasksHeading: 'Tareas',
    eventsHeading: 'Eventos',
    inMindHeading: 'En mente',
    emptyNotes: '_Sin notas._',
    emptyTasks: '_Sin tareas._',
    emptyEvents: '_Sin eventos._',
    emptyInMind: '_Sin elementos en mente._',
    untitledNote: 'Nota sin título',
    tagsLabel: 'Etiquetas',
    createdLabel: 'Creada',
    updatedLabel: 'Actualizada',
    pinnedFlag: 'Fijada',
    archivedFlag: 'Archivada',
    transcriptHeading: 'Transcripción de voz',
    priorityLabel: 'Prioridad',
    dueLabel: 'Vence',
    inProgressLabel: 'En progreso',
    allDayLabel: 'Todo el día',
    locationLabel: 'Ubicación',
    recurrenceLabel: 'Recurrencia',
    notesFieldLabel: 'Notas',
    priorities: {
      high: 'Alta',
      medium: 'Media',
      low: 'Baja',
    },
    inMindStatuses: {
      proposed: 'Propuesto',
      active: 'Activo',
      snoozed: 'Pospuesto',
      scheduled: 'Programado',
      done: 'Completado',
      archived: 'Archivado',
      dismissed: 'Descartado',
    },
  },
  en: {
    dateLabel: 'Date',
    timezoneLabel: 'Timezone',
    notesHeading: 'Notes',
    tasksHeading: 'Tasks',
    eventsHeading: 'Events',
    inMindHeading: 'In mind',
    emptyNotes: '_No notes._',
    emptyTasks: '_No tasks._',
    emptyEvents: '_No events._',
    emptyInMind: '_No items in mind._',
    untitledNote: 'Untitled note',
    tagsLabel: 'Tags',
    createdLabel: 'Created',
    updatedLabel: 'Updated',
    pinnedFlag: 'Pinned',
    archivedFlag: 'Archived',
    transcriptHeading: 'Voice transcript',
    priorityLabel: 'Priority',
    dueLabel: 'Due',
    inProgressLabel: 'In progress',
    allDayLabel: 'All day',
    locationLabel: 'Location',
    recurrenceLabel: 'Recurrence',
    notesFieldLabel: 'Notes',
    priorities: {
      high: 'High',
      medium: 'Medium',
      low: 'Low',
    },
    inMindStatuses: {
      proposed: 'Proposed',
      active: 'Active',
      snoozed: 'Snoozed',
      scheduled: 'Scheduled',
      done: 'Done',
      archived: 'Archived',
      dismissed: 'Dismissed',
    },
  },
};

const VALID_PRIORITIES: ReadonlySet<string> = new Set(['high', 'medium', 'low']);
const VALID_IN_MIND_STATUSES: ReadonlySet<string> = new Set([
  'proposed',
  'active',
  'snoozed',
  'scheduled',
  'done',
  'archived',
  'dismissed',
]);

function normalizeSingleLine(value: string): string {
  return value.replace(/\r?\n+/g, ' ').trim();
}

function indentMultiline(text: string, prefix = '  '): string {
  return text
    .trim()
    .split(/\r?\n/)
    .map((line) => `${prefix}${line}`)
    .join('\n');
}

function formatHashTags(tagSlugs: readonly string[]): string {
  const unique = new Set<string>();
  for (const raw of tagSlugs) {
    const cleaned = raw.trim().replace(/^#+/, '');
    if (cleaned.length > 0) {
      unique.add(`#${cleaned}`);
    }
  }
  return Array.from(unique).join(' ');
}

function formatClockMinutes(totalMinutes: number): string {
  const clamped = ((Math.round(totalMinutes) % 1440) + 1440) % 1440;
  const hours = Math.floor(clamped / 60);
  const mins = clamped % 60;
  return `${String(hours).padStart(2, '0')}:${String(mins).padStart(2, '0')}`;
}

function formatApiEventDateTime(event: CalendarEvent, copy: MarkdownCopy): string {
  if (event.allDay) {
    const datePart = event.startAt.slice(0, 10);
    return `${datePart} (${copy.allDayLabel})`;
  }
  return `${event.startAt} – ${event.endAt}`;
}

function mapApiNote(note: Note): MarkdownExportNote {
  return {
    title: note.title,
    body: note.body,
    transcript: note.transcript,
    tagSlugs: note.tagSlugs ?? [],
    pinned: note.pinned,
    archived: note.archived,
    createdAt: note.createdAt,
    updatedAt: note.updatedAt,
  };
}

function mapApiTask(task: Task): MarkdownExportTask {
  const subtasks = (task.subtasks ?? [])
    .filter((subtask) => subtask.deletedAt === null)
    .slice()
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((subtask) => ({
      title: subtask.title,
      completed: subtask.completed,
    }));

  const descriptionParts = [task.description?.trim(), task.embeddedNote?.trim()].filter(
    (part): part is string => Boolean(part && part.length > 0),
  );

  return {
    title: task.title,
    status: task.status,
    priority: task.priority,
    dueText: task.dueAt ?? task.scheduledStartAt ?? null,
    description: descriptionParts.length > 0 ? descriptionParts.join('\n\n') : null,
    subtasks,
  };
}

function mapApiEvent(event: CalendarEvent, copy: MarkdownCopy): MarkdownExportEvent {
  return {
    title: event.title,
    dateTimeText: formatApiEventDateTime(event, copy),
    location: event.location?.trim() || null,
    recurrenceRule: event.recurrenceRule?.trim() || null,
    notes: event.description?.trim() || null,
  };
}

function mapApiInMind(item: InMindItem): MarkdownExportInMind {
  return {
    title: item.title,
    context: item.context?.trim() || null,
    status: item.status,
  };
}

export function accountExportBundleToMarkdownDocument(
  bundle: AccountExportBundle,
  locale: SupportedLocale,
): MarkdownExportDocument {
  const copy = MARKDOWN_COPY[locale];
  return {
    exportedAt: bundle.exportedAt,
    timezone: bundle.user.timezone || resolveLocalTimezone(),
    notes: bundle.notes.filter((note) => note.deletedAt === null).map(mapApiNote),
    tasks: bundle.tasks.filter((task) => task.deletedAt === null).map(mapApiTask),
    events: bundle.calendarEvents
      .filter((event) => event.deletedAt === null)
      .map((event) => mapApiEvent(event, copy)),
    inMindItems: bundle.inMindItems.filter((item) => item.deletedAt === null).map(mapApiInMind),
  };
}

function readLocalJsonArray(
  key: string,
  storage: Pick<Storage, 'getItem'> | null | undefined,
): readonly Record<string, unknown>[] {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== 'undefined' && window.localStorage
          ? window.localStorage
          : null;
    if (!target) {
      return [];
    }
    const raw = target.getItem(key);
    if (!raw) {
      return [];
    }
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter(isRecord);
  } catch {
    return [];
  }
}

export async function readLocalWorkspaceMarkdownDocument(
  syncEngine: SyncEngine,
  locale: SupportedLocale,
  storage?: Pick<Storage, 'getItem'> | null,
): Promise<MarkdownExportDocument> {
  const copy = MARKDOWN_COPY[locale];

  let localNotes: readonly Note[] = [];
  try {
    localNotes = await syncEngine.storage.listNotes({ includeDeleted: false });
  } catch {
    localNotes = [];
  }

  const rawTasks = readLocalJsonArray(LOCAL_TASKS_STORAGE_KEY, storage);
  const tasks: MarkdownExportTask[] = [];
  for (const record of rawTasks) {
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    if (!title) {
      continue;
    }
    const rawStatus = record.status;
    const status: MarkdownExportTask['status'] =
      rawStatus === 'done' || rawStatus === 'in_progress' || rawStatus === 'pending'
        ? rawStatus
        : 'pending';
    const rawPriority = record.priority;
    const priority: TaskPriority | null =
      typeof rawPriority === 'string' && VALID_PRIORITIES.has(rawPriority)
        ? (rawPriority as TaskPriority)
        : null;
    const dueLabel = typeof record.dueLabel === 'string' ? record.dueLabel.trim() : '';
    const dueTime = typeof record.dueTime === 'string' ? record.dueTime.trim() : '';
    const dueText = [dueLabel, dueTime].filter(Boolean).join(' ') || null;

    const descParts = [
      typeof record.description === 'string' ? record.description.trim() : '',
      typeof record.notes === 'string' ? record.notes.trim() : '',
    ].filter(Boolean);

    const subtasks: MarkdownExportSubtask[] = [];
    if (Array.isArray(record.subtasks)) {
      for (const rawSub of record.subtasks) {
        if (!isRecord(rawSub)) {
          continue;
        }
        const subTitle = typeof rawSub.title === 'string' ? rawSub.title.trim() : '';
        if (subTitle) {
          subtasks.push({
            title: subTitle,
            completed: rawSub.completed === true,
          });
        }
      }
    }

    tasks.push({
      title,
      status,
      priority,
      dueText,
      description: descParts.length > 0 ? descParts.join('\n\n') : null,
      subtasks,
    });
  }

  const rawEvents = readLocalJsonArray(LOCAL_EVENTS_STORAGE_KEY, storage);
  const events: MarkdownExportEvent[] = [];
  for (const record of rawEvents) {
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    if (!title) {
      continue;
    }
    const dateIso = typeof record.dateIso === 'string' ? record.dateIso.trim() : '';
    const allDay = record.allDay === true;
    const startHour = typeof record.startHour === 'number' ? record.startHour : 9;
    const startMinute = typeof record.startMinute === 'number' ? record.startMinute : 0;
    const durationMinutes =
      typeof record.durationMinutes === 'number' && record.durationMinutes > 0
        ? record.durationMinutes
        : 60;

    let dateTimeText: string;
    if (allDay) {
      dateTimeText = dateIso ? `${dateIso} (${copy.allDayLabel})` : copy.allDayLabel;
    } else {
      const startTotal = startHour * 60 + startMinute;
      const endTotal = startTotal + durationMinutes;
      const timeRange = `${formatClockMinutes(startTotal)}–${formatClockMinutes(endTotal)}`;
      dateTimeText = dateIso ? `${dateIso} ${timeRange}` : timeRange;
    }

    events.push({
      title,
      dateTimeText,
      location: typeof record.location === 'string' ? record.location.trim() || null : null,
      recurrenceRule:
        typeof record.recurrenceRule === 'string' ? record.recurrenceRule.trim() || null : null,
      notes: typeof record.notes === 'string' ? record.notes.trim() || null : null,
    });
  }

  const rawInMind = readLocalJsonArray(LOCAL_IN_MIND_STORAGE_KEY, storage);
  const inMindItems: MarkdownExportInMind[] = [];
  for (const record of rawInMind) {
    const title = typeof record.title === 'string' ? record.title.trim() : '';
    if (!title) {
      continue;
    }
    const rawStatus = record.status;
    const status: InMindStatus =
      typeof rawStatus === 'string' && VALID_IN_MIND_STATUSES.has(rawStatus)
        ? (rawStatus as InMindStatus)
        : 'active';
    inMindItems.push({
      title,
      context: typeof record.context === 'string' ? record.context.trim() || null : null,
      status,
    });
  }

  return {
    exportedAt: new Date().toISOString(),
    timezone: resolveLocalTimezone(),
    notes: localNotes.filter((note) => note.deletedAt === null).map(mapApiNote),
    tasks,
    events,
    inMindItems,
  };
}

export function formatWorkspaceMarkdownExport(
  doc: MarkdownExportDocument,
  locale: SupportedLocale,
): string {
  const copy = MARKDOWN_COPY[locale];
  const lines: string[] = [];

  lines.push('# Cedar Workspace — Export');
  lines.push('');
  lines.push(`- **${copy.dateLabel}:** ${doc.exportedAt}`);
  lines.push(`- **${copy.timezoneLabel}:** ${doc.timezone}`);
  lines.push('');

  // ── Notes ───────────────────────────────────────────────────────
  lines.push(`## ${copy.notesHeading}`);
  lines.push('');
  if (doc.notes.length === 0) {
    lines.push(copy.emptyNotes);
    lines.push('');
  } else {
    doc.notes.forEach((note, index) => {
      const heading = note.title?.trim() ? normalizeSingleLine(note.title) : copy.untitledNote;
      lines.push(`### ${heading}`);
      lines.push('');

      const formattedTags = formatHashTags(note.tagSlugs);
      if (formattedTags.length > 0) {
        lines.push(`- **${copy.tagsLabel}:** ${formattedTags}`);
      }

      const flags: string[] = [];
      if (note.pinned) {
        flags.push(copy.pinnedFlag);
      }
      if (note.archived) {
        flags.push(copy.archivedFlag);
      }
      const timestampLine = `- **${copy.createdLabel}:** ${note.createdAt} · **${copy.updatedLabel}:** ${note.updatedAt}`;
      lines.push(flags.length > 0 ? `${timestampLine} · ${flags.join(', ')}` : timestampLine);
      lines.push('');

      const body = note.body.trim();
      if (body.length > 0) {
        lines.push(body);
        lines.push('');
      }

      const transcript = note.transcript?.trim() ?? '';
      if (transcript.length > 0) {
        lines.push(`#### ${copy.transcriptHeading}`);
        lines.push('');
        lines.push(transcript);
        lines.push('');
      }

      if (index < doc.notes.length - 1) {
        lines.push('---');
        lines.push('');
      }
    });
  }

  // ── Tasks ───────────────────────────────────────────────────────
  lines.push(`## ${copy.tasksHeading}`);
  lines.push('');
  if (doc.tasks.length === 0) {
    lines.push(copy.emptyTasks);
    lines.push('');
  } else {
    for (const task of doc.tasks) {
      const checkbox = task.status === 'done' ? '[x]' : '[ ]';
      const meta: string[] = [];
      if (task.priority !== null) {
        meta.push(`${copy.priorityLabel}: ${copy.priorities[task.priority]}`);
      }
      if (task.dueText) {
        meta.push(`${copy.dueLabel}: ${normalizeSingleLine(task.dueText)}`);
      }
      if (task.status === 'in_progress') {
        meta.push(copy.inProgressLabel);
      }
      const suffix = meta.length > 0 ? ` — ${meta.join(' · ')}` : '';
      lines.push(`- ${checkbox} ${normalizeSingleLine(task.title)}${suffix}`);

      if (task.description) {
        lines.push(indentMultiline(task.description));
      }

      for (const subtask of task.subtasks) {
        const subBox = subtask.completed ? '[x]' : '[ ]';
        lines.push(`  - ${subBox} ${normalizeSingleLine(subtask.title)}`);
      }
    }
    lines.push('');
  }

  // ── Events ──────────────────────────────────────────────────────
  lines.push(`## ${copy.eventsHeading}`);
  lines.push('');
  if (doc.events.length === 0) {
    lines.push(copy.emptyEvents);
    lines.push('');
  } else {
    for (const event of doc.events) {
      lines.push(`- **${normalizeSingleLine(event.title)}** — ${event.dateTimeText}`);
      if (event.location) {
        lines.push(`  - ${copy.locationLabel}: ${normalizeSingleLine(event.location)}`);
      }
      if (event.recurrenceRule) {
        lines.push(`  - ${copy.recurrenceLabel}: ${normalizeSingleLine(event.recurrenceRule)}`);
      }
      if (event.notes) {
        lines.push(`  - ${copy.notesFieldLabel}: ${normalizeSingleLine(event.notes)}`);
      }
    }
    lines.push('');
  }

  // ── In mind ─────────────────────────────────────────────────────
  lines.push(`## ${copy.inMindHeading}`);
  lines.push('');
  if (doc.inMindItems.length === 0) {
    lines.push(copy.emptyInMind);
    lines.push('');
  } else {
    for (const item of doc.inMindItems) {
      const statusLabel = copy.inMindStatuses[item.status] ?? item.status;
      lines.push(`- **${normalizeSingleLine(item.title)}** (${statusLabel})`);
      if (item.context) {
        lines.push(`  - ${normalizeSingleLine(item.context)}`);
      }
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

export function formatAccountExportBundleAsMarkdown(
  bundle: AccountExportBundle,
  locale: SupportedLocale,
): string {
  return formatWorkspaceMarkdownExport(
    accountExportBundleToMarkdownDocument(bundle, locale),
    locale,
  );
}
