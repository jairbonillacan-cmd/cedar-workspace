import type { Note, NoteCaptureType } from '@cedar/domain';
import type { SupportedLocale } from '@cedar/i18n';
import { Kbd, cn } from '@cedar/ui';
import {
  Calendar,
  CheckCircle2,
  Circle,
  Clock,
  FileText,
  Image as ImageIcon,
  Layers,
  ListChecks,
  Mic,
  Moon,
  Plus,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react';
import {
  type CompositionEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import {
  type WorkspaceTaskItem,
  getTaskStatusPresentation,
  readStoredWorkspaceTasks,
} from '../features/notes/useWorkspaceTasks';
import { useAuth } from '../lib/auth-context';
import { useSyncEngine } from '../lib/clients';
import { useI18n } from '../lib/i18n';
import { useRouter } from '../lib/router';
import { useTheme } from '../lib/theme';
import './CommandPalette.css';

const MAX_IDLE_NOTES = 6;
const MAX_SEARCH_NOTES = 12;
const MAX_IDLE_TASKS = 5;
const MAX_SEARCH_TASKS = 10;
const IME_COMPOSITION_GUARD_MS = 50;

export type CommandPaletteItemKind = 'action' | 'note' | 'task';

interface CommandPaletteCopy {
  readonly dialogLabel: string;
  readonly searchLabel: string;
  readonly searchPlaceholder: string;
  readonly resultsLabel: string;
  readonly clearSearch: string;
  readonly closePalette: string;
  readonly groupActions: string;
  readonly groupNotes: string;
  readonly groupTasks: string;
  readonly actionNewNote: string;
  readonly actionGoNotes: string;
  readonly actionGoTasks: string;
  readonly actionGoCalendar: string;
  readonly actionGoSettings: string;
  readonly actionSwitchDark: string;
  readonly actionSwitchLight: string;
  readonly untitledNote: string;
  readonly emptyTitle: string;
  readonly emptyHint: string;
  readonly hintNavigate: string;
  readonly hintSelect: string;
  readonly resultsCount: (count: number) => string;
}

const COMMAND_PALETTE_COPY: Readonly<Record<SupportedLocale, CommandPaletteCopy>> = {
  es: {
    dialogLabel: 'Paleta de comandos y búsqueda rápida',
    searchLabel: 'Buscar notas, tareas o acciones',
    searchPlaceholder: 'Buscar notas, tareas o acciones…',
    resultsLabel: 'Resultados de búsqueda',
    clearSearch: 'Limpiar búsqueda',
    closePalette: 'Cerrar paleta de comandos',
    groupActions: 'Acciones rápidas',
    groupNotes: 'Notas',
    groupTasks: 'Tareas',
    actionNewNote: 'Nueva nota',
    actionGoNotes: 'Ir a Notas',
    actionGoTasks: 'Ir a Tareas',
    actionGoCalendar: 'Ir a Calendario',
    actionGoSettings: 'Ir a Ajustes',
    actionSwitchDark: 'Cambiar a modo oscuro',
    actionSwitchLight: 'Cambiar a modo claro',
    untitledNote: 'Nota sin título',
    emptyTitle: 'No encontramos coincidencias',
    emptyHint: 'Prueba con otro término o limpia la búsqueda',
    hintNavigate: 'Navegar',
    hintSelect: 'Abrir',
    resultsCount: (count) =>
      count === 0 ? 'Sin resultados' : count === 1 ? '1 resultado' : `${count} resultados`,
  },
  en: {
    dialogLabel: 'Command palette and instant search',
    searchLabel: 'Search notes, tasks, or actions',
    searchPlaceholder: 'Search notes, tasks, or actions…',
    resultsLabel: 'Search results',
    clearSearch: 'Clear search',
    closePalette: 'Close command palette',
    groupActions: 'Quick actions',
    groupNotes: 'Notes',
    groupTasks: 'Tasks',
    actionNewNote: 'New note',
    actionGoNotes: 'Go to Notes',
    actionGoTasks: 'Go to Tasks',
    actionGoCalendar: 'Go to Calendar',
    actionGoSettings: 'Go to Settings',
    actionSwitchDark: 'Switch to dark mode',
    actionSwitchLight: 'Switch to light mode',
    untitledNote: 'Untitled note',
    emptyTitle: 'No matching results',
    emptyHint: 'Try a different term or clear the search',
    hintNavigate: 'Navigate',
    hintSelect: 'Open',
    resultsCount: (count) =>
      count === 0 ? 'No results' : count === 1 ? '1 result' : `${count} results`,
  },
};

interface CommandPaletteEntry {
  readonly id: string;
  readonly kind: CommandPaletteItemKind;
  readonly label: string;
  readonly subtitle?: string;
  readonly meta?: string;
  readonly statusDot?: WorkspaceTaskItem['status'];
  readonly isCompleted?: boolean;
  readonly icon: ReactNode;
  readonly score: number;
  readonly onSelect: () => void;
}

interface CommandPaletteGroup {
  readonly id: 'actions' | 'notes' | 'tasks';
  readonly label: string;
  readonly items: readonly CommandPaletteEntry[];
}

interface QuickActionDefinition {
  readonly id: string;
  readonly label: string;
  readonly keywords: readonly string[];
  readonly icon: ReactNode;
  readonly onSelect: () => void;
}

/**
 * Strips combining diacritical marks and normalizes case/whitespace for
 * instant Spanish/English matching (e.g. "reunion" matches "Reunión semanal").
 */
export function normalizeSearchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

function tokenizeSearchQuery(query: string): readonly string[] {
  const normalized = normalizeSearchText(query);
  return normalized.length === 0 ? [] : normalized.split(/\s+/);
}

function scoreSearchMatch(
  tokens: readonly string[],
  fields: readonly (string | null | undefined)[],
): number {
  if (tokens.length === 0) {
    return 1;
  }

  const normalizedFields: string[] = [];
  for (const field of fields) {
    if (typeof field === 'string' && field.trim().length > 0) {
      const normalized = normalizeSearchText(field);
      if (normalized.length > 0) {
        normalizedFields.push(normalized);
      }
    }
  }

  if (normalizedFields.length === 0) {
    return 0;
  }

  const combined = normalizedFields.join(' ');
  for (const token of tokens) {
    if (!combined.includes(token)) {
      return 0;
    }
  }

  const primary = normalizedFields[0] ?? '';
  const fullQuery = tokens.join(' ');

  if (primary === fullQuery) {
    return 100;
  }
  if (primary.startsWith(fullQuery)) {
    return 80;
  }
  if (primary.includes(fullQuery)) {
    return 60;
  }
  if (tokens.every((token) => primary.includes(token))) {
    return 50;
  }
  return 30;
}

function isImeComposingKeyEvent(event: {
  readonly isComposing?: boolean;
  readonly keyCode?: number;
  readonly nativeEvent?: { readonly isComposing?: boolean; readonly keyCode?: number };
}): boolean {
  return (
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  );
}

function getNoteDisplayTitle(note: Note, untitledFallback: string): string {
  const trimmedTitle = note.title?.trim() ?? '';
  if (trimmedTitle.length > 0) {
    return trimmedTitle;
  }

  const firstBodyLine = note.body
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').trim())
    .find((line) => line.length > 0);
  if (firstBodyLine) {
    return firstBodyLine.slice(0, 72);
  }

  const firstTranscriptLine = note.transcript
    ?.split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (firstTranscriptLine) {
    return firstTranscriptLine.slice(0, 72);
  }

  return untitledFallback;
}

function getNoteDisplaySubtitle(note: Note, displayTitle: string): string | undefined {
  const summary = note.summary?.trim();
  if (summary && summary.length > 0) {
    return summary.replace(/\s+/g, ' ').slice(0, 96);
  }

  const source = note.body.trim() || note.transcript?.trim() || '';
  if (source.length === 0) {
    return undefined;
  }

  const lines = source
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    return undefined;
  }

  const hasExplicitTitle = (note.title?.trim().length ?? 0) > 0;
  const snippetLines =
    !hasExplicitTitle && lines[0] === displayTitle.trim() ? lines.slice(1) : lines;

  const joined = snippetLines.join(' ').replace(/\s+/g, ' ').trim();
  return joined.length > 0 ? joined.slice(0, 96) : undefined;
}

function renderNoteCaptureIcon(captureType: NoteCaptureType): ReactNode {
  switch (captureType) {
    case 'voice':
      return <Mic size={16} strokeWidth={1.5} aria-hidden="true" />;
    case 'image':
      return <ImageIcon size={16} strokeWidth={1.5} aria-hidden="true" />;
    case 'mixed':
      return <Layers size={16} strokeWidth={1.5} aria-hidden="true" />;
    default:
      return <FileText size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
}

function renderTaskStatusIcon(status: WorkspaceTaskItem['status']): ReactNode {
  switch (status) {
    case 'done':
      return <CheckCircle2 size={16} strokeWidth={1.5} aria-hidden="true" />;
    case 'in_progress':
      return <Clock size={16} strokeWidth={1.5} aria-hidden="true" />;
    default:
      return <Circle size={16} strokeWidth={1.5} aria-hidden="true" />;
  }
}

export interface UseCommandPaletteShortcutOptions {
  /** Disables the global Cmd/Ctrl+K listener when false (defaults to true). */
  readonly enabled?: boolean;
}

/**
 * Registers the global `Cmd+K` / `Ctrl+K` keyboard shortcut to toggle the command palette.
 * Safely ignores IME composition events and auto-repeated keydown holds.
 */
export function useCommandPaletteShortcut(
  onToggle: () => void,
  options: UseCommandPaletteShortcutOptions = {},
): void {
  const { enabled = true } = options;
  const onToggleRef = useRef(onToggle);
  onToggleRef.current = onToggle;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.repeat || isImeComposingKeyEvent(event)) {
        return;
      }

      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === 'k'
      ) {
        event.preventDefault();
        onToggleRef.current();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [enabled]);
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Optional callback when a note item is chosen (defaults to navigating to `/notes?note=<id>`). */
  readonly onSelectNote?: (noteId: string) => void;
  /** Optional callback when the "New note" quick action is chosen. */
  readonly onQuickNewNote?: () => void;
  /** Optional callback when a task item is chosen (defaults to navigating to `/tasks?task=<id>`). */
  readonly onSelectTask?: (taskId: string, task: WorkspaceTaskItem) => void;
  /** Explicit user ID for stored workspace tasks (defaults to active auth user or `'local'`). */
  readonly userId?: string;
  /** Optional portal mount target (defaults to `document.body`). */
  readonly container?: HTMLElement | null;
  readonly className?: string;
}

export function CommandPalette({
  open,
  onOpenChange,
  onSelectNote,
  onQuickNewNote,
  onSelectTask,
  userId,
  container,
  className,
}: CommandPaletteProps): ReactNode {
  const { locale } = useI18n();
  const { resolvedTheme, setMode } = useTheme();
  const { push } = useRouter();
  const { user } = useAuth();
  const syncEngine = useSyncEngine();

  const copy = COMMAND_PALETTE_COPY[locale];
  const resolvedUserId = userId ?? user?.id ?? 'local';

  const baseId = useId();
  const inputId = `${baseId}-input`;
  const listboxId = `${baseId}-listbox`;

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [notes, setNotes] = useState<readonly Note[]>([]);
  const [tasks, setTasks] = useState<readonly WorkspaceTaskItem[]>([]);

  const panelRef = useRef<HTMLDialogElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const backdropPointerDownRef = useRef<boolean | null>(null);
  const lastCompositionEndAtRef = useRef<number | null>(null);

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  const closePalette = useCallback(() => {
    onOpenChangeRef.current(false);
  }, []);

  // Reset query and active index only when opening transitions from closed to open.
  useEffect(() => {
    if (!open) {
      return;
    }
    setQuery('');
    setActiveIndex(0);
  }, [open]);

  // Load workspace tasks whenever the palette opens or active user changes while open.
  useEffect(() => {
    if (!open) {
      return;
    }
    const storedTasks = readStoredWorkspaceTasks(resolvedUserId).filter((task) => !task.archived);
    storedTasks.sort((a, b) => {
      const aDone = a.status === 'done' ? 1 : 0;
      const bDone = b.status === 'done' ? 1 : 0;
      if (aDone !== bDone) {
        return aDone - bDone;
      }
      return b.updatedAt.localeCompare(a.updatedAt);
    });
    setTasks(storedTasks);
  }, [open, resolvedUserId]);

  // Load notes from SyncEngine storage whenever the palette opens.
  useEffect(() => {
    if (!open) {
      return;
    }

    let cancelled = false;

    const loadNotes = async (): Promise<void> => {
      try {
        if (!syncEngine.storage || typeof syncEngine.storage.listNotes !== 'function') {
          if (!cancelled) {
            setNotes([]);
          }
          return;
        }
        const storedNotes = await syncEngine.storage.listNotes();
        if (cancelled) {
          return;
        }
        const activeNotes = storedNotes
          .filter((note) => note.deletedAt === null && !note.archived)
          .sort((a, b) => {
            if (a.pinned !== b.pinned) {
              return a.pinned ? -1 : 1;
            }
            return b.updatedAt.localeCompare(a.updatedAt);
          });
        setNotes(activeNotes);
      } catch {
        if (!cancelled) {
          setNotes([]);
        }
      }
    };

    void loadNotes();

    return () => {
      cancelled = true;
    };
  }, [open, syncEngine]);

  // Manage focus entry, return focus on close, Escape dismissal, and Tab containment.
  useEffect(() => {
    if (!open) {
      const previous = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previous?.isConnected) {
        previous.focus({ preventScroll: true });
      }
      return;
    }

    if (typeof document !== 'undefined') {
      const currentActive = document.activeElement;
      previousFocusRef.current = currentActive instanceof HTMLElement ? currentActive : null;
    }

    inputRef.current?.focus({ preventScroll: true });

    const handleDocumentKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || isImeComposingKeyEvent(event)) {
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePalette();
        return;
      }

      if (event.key === 'Tab' && panelRef.current) {
        const focusables = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>(
            'input:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])',
          ),
        );
        if (focusables.length === 0) {
          return;
        }
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const active = document.activeElement;

        if (!panelRef.current.contains(active)) {
          event.preventDefault();
          first?.focus();
          return;
        }

        if (event.shiftKey && active === first) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first?.focus();
        }
      }
    };

    document.addEventListener('keydown', handleDocumentKeyDown);
    return () => {
      document.removeEventListener('keydown', handleDocumentKeyDown);
    };
  }, [closePalette, open]);

  const queryTokens = useMemo(() => tokenizeSearchQuery(query), [query]);
  const isSearching = queryTokens.length > 0;

  const quickActionDefinitions = useMemo<readonly QuickActionDefinition[]>(() => {
    const isDark = resolvedTheme === 'dark';
    return [
      {
        id: 'action-new-note',
        label: copy.actionNewNote,
        keywords: ['nueva nota', 'crear nota', 'escribir', 'new note', 'create note'],
        icon: <Plus size={16} strokeWidth={1.5} aria-hidden="true" />,
        onSelect: () => {
          closePalette();
          if (onQuickNewNote) {
            onQuickNewNote();
          } else {
            push('/notes', { query: { new: '1' } });
          }
        },
      },
      {
        id: 'action-go-notes',
        label: copy.actionGoNotes,
        keywords: ['notas', 'inicio', 'espacio', 'notes', 'home', 'go to notes'],
        icon: <FileText size={16} strokeWidth={1.5} aria-hidden="true" />,
        onSelect: () => {
          closePalette();
          push('/notes');
        },
      },
      {
        id: 'action-go-tasks',
        label: copy.actionGoTasks,
        keywords: ['tareas', 'pendientes', 'checklist', 'tasks', 'todo', 'go to tasks'],
        icon: <ListChecks size={16} strokeWidth={1.5} aria-hidden="true" />,
        onSelect: () => {
          closePalette();
          push('/tasks');
        },
      },
      {
        id: 'action-go-calendar',
        label: copy.actionGoCalendar,
        keywords: ['calendario', 'agenda', 'eventos', 'calendar', 'schedule', 'go to calendar'],
        icon: <Calendar size={16} strokeWidth={1.5} aria-hidden="true" />,
        onSelect: () => {
          closePalette();
          push('/calendar');
        },
      },
      {
        id: 'action-go-settings',
        label: copy.actionGoSettings,
        keywords: [
          'ajustes',
          'configuracion',
          'preferencias',
          'apariencia',
          'settings',
          'preferences',
        ],
        icon: <Settings size={16} strokeWidth={1.5} aria-hidden="true" />,
        onSelect: () => {
          closePalette();
          push('/settings');
        },
      },
      {
        id: 'action-toggle-theme',
        label: isDark ? copy.actionSwitchLight : copy.actionSwitchDark,
        keywords: isDark
          ? ['tema', 'modo claro', 'claro', 'papel', 'theme', 'light mode', 'switch theme']
          : ['tema', 'modo oscuro', 'oscuro', 'oled', 'theme', 'dark mode', 'switch theme'],
        icon: isDark ? (
          <Sun size={16} strokeWidth={1.5} aria-hidden="true" />
        ) : (
          <Moon size={16} strokeWidth={1.5} aria-hidden="true" />
        ),
        onSelect: () => {
          closePalette();
          setMode(isDark ? 'light' : 'dark');
        },
      },
    ];
  }, [closePalette, copy, onQuickNewNote, push, resolvedTheme, setMode]);

  const groups = useMemo<readonly CommandPaletteGroup[]>(() => {
    const matchedActions: CommandPaletteEntry[] = [];
    for (const action of quickActionDefinitions) {
      const score = scoreSearchMatch(queryTokens, [action.label, ...action.keywords]);
      if (score > 0) {
        matchedActions.push({
          id: action.id,
          kind: 'action',
          label: action.label,
          icon: action.icon,
          score,
          onSelect: action.onSelect,
        });
      }
    }
    if (isSearching) {
      matchedActions.sort((a, b) => b.score - a.score);
    }

    const matchedNotes: CommandPaletteEntry[] = [];
    const noteLimit = isSearching ? MAX_SEARCH_NOTES : MAX_IDLE_NOTES;
    for (const note of notes) {
      const displayTitle = getNoteDisplayTitle(note, copy.untitledNote);
      const score = scoreSearchMatch(queryTokens, [
        displayTitle,
        note.body,
        note.summary,
        note.transcript,
        ...(note.tagSlugs ?? []),
      ]);
      if (score > 0) {
        matchedNotes.push({
          id: `note-${note.id}`,
          kind: 'note',
          label: displayTitle,
          subtitle: getNoteDisplaySubtitle(note, displayTitle),
          icon: renderNoteCaptureIcon(note.captureType),
          score,
          onSelect: () => {
            closePalette();
            if (onSelectNote) {
              onSelectNote(note.id);
            } else {
              push('/notes', { query: { note: note.id } });
            }
          },
        });
      }
    }
    if (isSearching) {
      matchedNotes.sort((a, b) => b.score - a.score);
    }
    const visibleNotes = matchedNotes.slice(0, noteLimit);

    const matchedTasks: CommandPaletteEntry[] = [];
    const taskLimit = isSearching ? MAX_SEARCH_TASKS : MAX_IDLE_TASKS;
    for (const task of tasks) {
      const statusMeta = getTaskStatusPresentation(task.status, locale);
      const score = scoreSearchMatch(queryTokens, [
        task.title,
        task.description,
        task.tag,
        task.notes,
        task.dueLabel,
        statusMeta.label,
        ...task.subtasks.map((subtask) => subtask.title),
      ]);
      if (score > 0) {
        const subtitleParts = [task.tag, task.dueLabel, task.description].filter(
          (part): part is string => typeof part === 'string' && part.trim().length > 0,
        );
        matchedTasks.push({
          id: `task-${task.id}`,
          kind: 'task',
          label: task.title,
          subtitle: subtitleParts.length > 0 ? subtitleParts.join(' · ') : undefined,
          meta: statusMeta.label,
          statusDot: task.status,
          isCompleted: task.status === 'done',
          icon: renderTaskStatusIcon(task.status),
          score,
          onSelect: () => {
            closePalette();
            if (onSelectTask) {
              onSelectTask(task.id, task);
            } else {
              push('/tasks', { query: { task: task.id } });
            }
          },
        });
      }
    }
    if (isSearching) {
      matchedTasks.sort((a, b) => b.score - a.score);
    }
    const visibleTasks = matchedTasks.slice(0, taskLimit);

    const orderedGroups: CommandPaletteGroup[] = [];
    const pushIfNonEmpty = (
      id: CommandPaletteGroup['id'],
      label: string,
      items: readonly CommandPaletteEntry[],
    ): void => {
      if (items.length > 0) {
        orderedGroups.push({ id, label, items });
      }
    };

    if (isSearching) {
      pushIfNonEmpty('notes', copy.groupNotes, visibleNotes);
      pushIfNonEmpty('tasks', copy.groupTasks, visibleTasks);
      pushIfNonEmpty('actions', copy.groupActions, matchedActions);
    } else {
      pushIfNonEmpty('actions', copy.groupActions, matchedActions);
      pushIfNonEmpty('notes', copy.groupNotes, visibleNotes);
      pushIfNonEmpty('tasks', copy.groupTasks, visibleTasks);
    }

    return orderedGroups;
  }, [
    closePalette,
    copy.groupActions,
    copy.groupNotes,
    copy.groupTasks,
    copy.untitledNote,
    isSearching,
    locale,
    notes,
    onSelectNote,
    onSelectTask,
    push,
    queryTokens,
    quickActionDefinitions,
    tasks,
  ]);

  const flatItems = useMemo<readonly CommandPaletteEntry[]>(
    () => groups.flatMap((group) => group.items),
    [groups],
  );

  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((item, index) => {
      map.set(item.id, index);
    });
    return map;
  }, [flatItems]);

  const safeActiveIndex =
    flatItems.length === 0 ? -1 : Math.min(Math.max(activeIndex, 0), flatItems.length - 1);
  const activeItem = safeActiveIndex >= 0 ? (flatItems[safeActiveIndex] ?? null) : null;

  const getOptionElementId = useCallback((itemId: string) => `${baseId}-opt-${itemId}`, [baseId]);

  // Keep active option visible inside the scrollable listbox when navigating with arrow keys.
  useEffect(() => {
    if (!open || !activeItem || typeof document === 'undefined') {
      return;
    }
    const element = document.getElementById(getOptionElementId(activeItem.id));
    if (element && typeof element.scrollIntoView === 'function') {
      element.scrollIntoView({ block: 'nearest' });
    }
  }, [activeItem, getOptionElementId, open]);

  const handleCompositionEnd = useCallback((event: CompositionEvent<HTMLInputElement>) => {
    lastCompositionEndAtRef.current = event.timeStamp;
  }, []);

  const handleInputKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (isImeComposingKeyEvent(event)) {
        return;
      }

      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((current) => (current + 1) % flatItems.length);
        }
        return;
      }

      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (flatItems.length > 0) {
          setActiveIndex((current) => (current - 1 + flatItems.length) % flatItems.length);
        }
        return;
      }

      if (event.key === 'Enter') {
        event.preventDefault();
        const lastEnd = lastCompositionEndAtRef.current;
        if (lastEnd !== null && Math.abs(event.timeStamp - lastEnd) < IME_COMPOSITION_GUARD_MS) {
          return;
        }
        if (activeItem) {
          activeItem.onSelect();
        }
        return;
      }

      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePalette();
      }
    },
    [activeItem, closePalette, flatItems.length],
  );

  const handleClearQuery = useCallback(() => {
    setQuery('');
    setActiveIndex(0);
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const handleBackdropMouseDown = useCallback((event: ReactMouseEvent<HTMLDivElement>) => {
    backdropPointerDownRef.current = event.target === event.currentTarget;
  }, []);

  const handleBackdropClick = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      const startedOutside = backdropPointerDownRef.current;
      backdropPointerDownRef.current = null;
      if (event.target === event.currentTarget && startedOutside !== false) {
        closePalette();
      }
    },
    [closePalette],
  );

  const handleBackdropKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>) => {
      if (event.defaultPrevented || isImeComposingKeyEvent(event)) {
        return;
      }
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closePalette();
      }
    },
    [closePalette],
  );

  if (!open || typeof document === 'undefined') {
    return null;
  }

  const mountTarget = container ?? document.body;

  return createPortal(
    <div
      className="cedar-cmdk__backdrop cedar-no-motion"
      data-testid="command-palette-backdrop"
      onMouseDown={handleBackdropMouseDown}
      onClick={handleBackdropClick}
      onKeyDown={handleBackdropKeyDown}
    >
      <dialog
        ref={panelRef}
        open
        aria-modal="true"
        aria-label={copy.dialogLabel}
        className={cn('cedar-cmdk__panel cedar-no-motion', className)}
      >
        <div className="cedar-cmdk__header">
          <span className="cedar-cmdk__search-icon" aria-hidden="true">
            <Search size={18} strokeWidth={1.5} />
          </span>

          <label htmlFor={inputId} className="sr-only">
            {copy.searchLabel}
          </label>

          <input
            ref={inputRef}
            id={inputId}
            type="text"
            role="combobox"
            aria-autocomplete="list"
            aria-expanded="true"
            aria-controls={listboxId}
            aria-activedescendant={activeItem ? getOptionElementId(activeItem.id) : undefined}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            placeholder={copy.searchPlaceholder}
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onCompositionEnd={handleCompositionEnd}
            onKeyDown={handleInputKeyDown}
            className="cedar-cmdk__input"
          />

          <div className="cedar-cmdk__header-actions">
            {query.length > 0 ? (
              <button
                type="button"
                className="cedar-cmdk__clear-btn"
                aria-label={copy.clearSearch}
                onClick={handleClearQuery}
              >
                <X size={16} strokeWidth={1.5} aria-hidden="true" />
              </button>
            ) : null}

            <button
              type="button"
              className="cedar-cmdk__esc-btn"
              aria-label={copy.closePalette}
              onClick={closePalette}
            >
              <Kbd size="sm">Esc</Kbd>
            </button>
          </div>
        </div>

        <output className="sr-only" aria-live="polite" aria-atomic="true">
          {copy.resultsCount(flatItems.length)}
        </output>

        <div
          id={listboxId}
          // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA combobox popup requires role="listbox" with aria-activedescendant
          role="listbox"
          tabIndex={-1}
          aria-label={copy.resultsLabel}
          className="cedar-cmdk__list"
        >
          {groups.length > 0 ? (
            groups.map((group) => {
              const groupHeadingId = `${baseId}-group-${group.id}`;
              return (
                <div
                  key={group.id}
                  // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA listbox sections use role="group" with aria-labelledby
                  role="group"
                  aria-labelledby={groupHeadingId}
                  className="cedar-cmdk__group"
                >
                  <div id={groupHeadingId} className="cedar-cmdk__group-label">
                    {group.label}
                  </div>
                  {group.items.map((item) => {
                    const itemIndex = indexById.get(item.id) ?? -1;
                    const isActive = itemIndex === safeActiveIndex;
                    return (
                      <div
                        key={item.id}
                        id={getOptionElementId(item.id)}
                        // biome-ignore lint/a11y/useSemanticElements: WAI-ARIA combobox popup items require role="option" for rich multi-line content
                        role="option"
                        aria-selected={isActive}
                        tabIndex={-1}
                        data-active={isActive ? 'true' : undefined}
                        data-kind={item.kind}
                        className="cedar-cmdk__option"
                        onMouseDown={(event) => {
                          event.preventDefault();
                        }}
                        onMouseMove={() => {
                          if (itemIndex >= 0 && itemIndex !== safeActiveIndex) {
                            setActiveIndex(itemIndex);
                          }
                        }}
                        onClick={item.onSelect}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            item.onSelect();
                          }
                        }}
                      >
                        <span className="cedar-cmdk__option-icon" aria-hidden="true">
                          {item.icon}
                        </span>

                        <span className="cedar-cmdk__option-content">
                          <span
                            className="cedar-cmdk__option-title"
                            data-completed={item.isCompleted ? 'true' : undefined}
                          >
                            {item.label}
                          </span>
                          {item.subtitle ? (
                            <span className="cedar-cmdk__option-subtitle">{item.subtitle}</span>
                          ) : null}
                        </span>

                        <span className="cedar-cmdk__option-trailing">
                          {item.meta ? (
                            <span className="cedar-cmdk__option-meta">
                              {item.statusDot ? (
                                <span
                                  className="cedar-cmdk__status-dot"
                                  data-status={item.statusDot}
                                  aria-hidden="true"
                                />
                              ) : null}
                              <span>{item.meta}</span>
                            </span>
                          ) : null}
                          <Kbd size="sm" className="cedar-cmdk__enter-hint" aria-hidden="true">
                            ↵
                          </Kbd>
                        </span>
                      </div>
                    );
                  })}
                </div>
              );
            })
          ) : (
            <div className="cedar-cmdk__empty">
              <p className="cedar-cmdk__empty-title">{copy.emptyTitle}</p>
              <p className="cedar-cmdk__empty-hint">{copy.emptyHint}</p>
            </div>
          )}
        </div>

        <div className="cedar-cmdk__footer" aria-hidden="true">
          <div className="cedar-cmdk__hints">
            <span className="cedar-cmdk__hint">
              <Kbd keys={['↑', '↓']} size="sm" />
              <span>{copy.hintNavigate}</span>
            </span>
            <span className="cedar-cmdk__hint">
              <Kbd size="sm">↵</Kbd>
              <span>{copy.hintSelect}</span>
            </span>
          </div>
          <span className="cedar-cmdk__count">{copy.resultsCount(flatItems.length)}</span>
        </div>
      </dialog>
    </div>,
    mountTarget,
  );
}

export default CommandPalette;
