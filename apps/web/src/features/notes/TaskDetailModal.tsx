import {
  Badge,
  BottomSheet,
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  IconButton,
  Input,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@cedar/ui';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  CalendarClock,
  Check,
  FileText,
  Flag,
  GripHorizontal,
  ListChecks,
  Pencil,
  Plus,
  Tag,
  Trash2,
  X,
} from 'lucide-react';
import {
  AnimatePresence,
  LayoutGroup,
  type Variants,
  useAnimate,
  useDragControls,
  useMotionValue,
  useReducedMotionConfig,
} from 'motion/react';
import * as m from 'motion/react-m';
import {
  type FormEvent,
  type PointerEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { HoverHighlight, MorphGhost, RadialReveal } from '../../components/morph';
import {
  MORPH_SPRING,
  isReduceMotionPreferred,
  liquidMorphEase,
} from '../../components/morph-motion';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import { useInertBackground } from '../../lib/modal-inert';
import { useOptionalRouter } from '../../lib/router';
import { useCompactViewport } from '../../lib/use-compact-viewport';
import { DatePickerPopover, TimePickerPopover } from './DateTimePickers';
import {
  type QuickPostponePreset,
  type QuickPostponeResult,
  type UpdateWorkspaceTaskPatch,
  type WorkspaceTaskItem,
  type WorkspaceTaskSubtask,
  computeQuickPostponeTarget,
  getPriorityPresentation,
  getTaskStatusPresentation,
} from './useWorkspaceTasks';
import './TaskDetailModal.css';

const LazyTaskDetailRichNoteEditor = lazy(() => import('./TaskDetailRichNoteEditor'));

export interface TaskDetailModalProps {
  readonly task: WorkspaceTaskItem | null;
  readonly locale: 'es' | 'en';
  readonly onClose: () => void;
  readonly onUpdateTask: (taskId: string, patch: UpdateWorkspaceTaskPatch) => void;
  readonly onPostponeTask?: (
    task: WorkspaceTaskItem,
    preset: QuickPostponePreset,
    target: QuickPostponeResult,
  ) => void;
  readonly onToggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly onAddSubtask: (taskId: string, title: string) => void;
  readonly onUpdateSubtask?: (taskId: string, subtaskId: string, title: string) => void;
  readonly onReorderSubtasks?: (taskId: string, subtasks: readonly WorkspaceTaskSubtask[]) => void;
  readonly onDeleteSubtask?: (taskId: string, subtaskId: string) => void;
  readonly onArchiveTask: (taskId: string) => void;
  readonly onDeleteTask: (taskId: string) => void;
}

type ConfirmAction = null | 'archive' | 'delete';

const DEFAULT_WIDTH = 496;
const DEFAULT_HEIGHT = 576;
const MIN_WIDTH = 280;
const MIN_HEIGHT = 380;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'textarea:not([disabled])',
  'select:not([disabled])',
  '[contenteditable="true"]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function isModifiedNavigationClick(event: ReactMouseEvent<HTMLAnchorElement>): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (el) => !el.hasAttribute('hidden') && !el.closest('[inert], [aria-hidden="true"]'),
  );
}

function computeInitialRect(): { x: number; y: number; width: number; height: number } {
  if (typeof window === 'undefined') {
    return { x: 160, y: 96, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  }
  const width = Math.min(DEFAULT_WIDTH, Math.max(280, window.innerWidth - 24));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(280, window.innerHeight - 64));
  const x = Math.max(12, Math.round((window.innerWidth - width) / 2));
  const y = Math.max(24, Math.round((window.innerHeight - height) / 2));
  return { x, y, width, height };
}

/** Viewport margin the floating window can be thrown to (it springs back from beyond). */
const EDGE = 12;

interface InspectorRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Transform (relative to the window's resting box) that lands the window on its task row. */
interface MorphOrigin {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/**
 * Rows opt in with data-task-morph-id. The window grows out of the row it was
 * opened from and shrinks back into it on close; with no row (e.g. the task was
 * just deleted) it simply blurs away in place.
 */
function morphOriginFor(taskId: string | null, rect: InspectorRect): MorphOrigin | null {
  if (taskId === null || typeof document === 'undefined') {
    return null;
  }
  const rows = document.querySelectorAll<HTMLElement>('[data-task-morph-id]');
  const row = Array.from(rows).find((node) => node.dataset.taskMorphId === taskId);
  if (!row) {
    return null;
  }
  const box = row.getBoundingClientRect();
  if (box.width === 0 || box.height === 0) {
    return null;
  }
  const scale = Math.min(1, Math.max(0.35, box.width / rect.width));
  return {
    x: box.left - rect.x,
    y: box.top + box.height / 2 - (rect.y + (rect.height * scale) / 2),
    scale,
  };
}

const INSPECTOR_VARIANTS: Variants = {
  hidden: (origin: MorphOrigin | null) => {
    if (isReduceMotionPreferred()) {
      return { opacity: 0 };
    }
    return origin
      ? { opacity: 0, x: origin.x, y: origin.y, scale: origin.scale, filter: 'blur(14px)' }
      : { opacity: 0, x: 0, y: 14, scale: 0.95, filter: 'blur(16px)' };
  },
  shown: () =>
    isReduceMotionPreferred()
      ? {
          opacity: 1,
          x: 0,
          y: 0,
          scale: 1,
          transition: { duration: 0.12 },
        }
      : {
          opacity: 1,
          x: 0,
          y: 0,
          scale: 1,
          filter: 'blur(0px)',
          transition: {
            duration: 0.48,
            ease: liquidMorphEase,
            opacity: { duration: 0.24, ease: [0.22, 1, 0.36, 1] },
            filter: { duration: 0.38, ease: liquidMorphEase },
          },
        },
  gone: (origin: MorphOrigin | null) => {
    if (isReduceMotionPreferred()) {
      return { opacity: 0, transition: { duration: 0.1 } };
    }
    return origin
      ? {
          opacity: 0,
          x: origin.x,
          y: origin.y,
          scale: origin.scale,
          filter: 'blur(14px)',
          transition: {
            duration: 0.38,
            ease: liquidMorphEase,
            opacity: { duration: 0.2, delay: 0.08 },
            filter: { duration: 0.22 },
          },
        }
      : {
          opacity: 0,
          scale: 0.96,
          filter: 'blur(12px)',
          transition: { duration: 0.22, ease: [0.4, 0, 1, 1] },
        };
  },
};

/** Inline confirmation grows out of the Archive / Delete button that asked for it. */
const confirmMorphId = (action: 'archive' | 'delete'): string =>
  `cedar-inspector-confirm-${action}`;

export function TaskDetailModal({
  task,
  locale,
  onClose,
  onUpdateTask,
  onPostponeTask,
  onToggleSubtask,
  onAddSubtask,
  onUpdateSubtask,
  onReorderSubtasks,
  onDeleteSubtask,
  onArchiveTask,
  onDeleteTask,
}: TaskDetailModalProps): ReactNode {
  const router = useOptionalRouter();
  const isMobile = useCompactViewport(59.99);
  const [rect, setRect] = useState(computeInitialRect);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [titleDraft, setTitleDraft] = useState(task?.title ?? '');
  const [descDraft, setDescDraft] = useState(task?.description ?? '');
  const [tagDraft, setTagDraft] = useState(task?.tag ?? '');
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [showSubtasks, setShowSubtasks] = useState(true);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [editingSubtaskId, setEditingSubtaskId] = useState<string | null>(null);
  const [editingSubtaskDraft, setEditingSubtaskDraft] = useState('');
  const [hoveredSubtaskId, setHoveredSubtaskId] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);
  const [livePostponeMessage, setLivePostponeMessage] = useState('');
  const subtaskHoverScope = useId();
  const confirmTitleId = useId();
  const confirmDescId = useId();

  // Drag is a transform offset (x/y) on top of the resting rect, so motion can
  // throw it with momentum and spring it back from the viewport edges.
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const dragControls = useDragControls();

  // Morph origin: measured exclusively in useLayoutEffect / event handlers, never during render.
  const [enterOriginState, setEnterOriginState] = useState<{
    readonly taskId: string | null;
    readonly origin: MorphOrigin | null;
  }>({ taskId: null, origin: null });
  const lastOpenTaskIdRef = useRef<string | null>(null);
  const exitOriginRef = useRef<MorphOrigin | null>(null);
  const rectRef = useRef(rect);
  rectRef.current = rect;

  const portalLayerRef = useRef<HTMLDivElement | null>(null);
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const scrimRef = useRef<HTMLDivElement | null>(null);
  const confirmDialogRef = useRef<HTMLDivElement | null>(null);
  const archiveBtnRef = useRef<HTMLButtonElement | null>(null);
  const deleteBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousConfirmActionRef = useRef<ConfirmAction>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const cancelConfirmBtnRef = useRef<HTMLButtonElement | null>(null);
  const subtaskEditInputRef = useRef<HTMLInputElement | null>(null);
  const previouslyFocusedRef = useRef<HTMLElement | null>(null);
  const wasDesktopOpenRef = useRef(false);
  const scrimBlockedByPopperRef = useRef(false);
  const resizeOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originW: number;
    originH: number;
    lastW: number;
    lastH: number;
  } | null>(null);

  const reduceMotion = useReducedMotionConfig();
  const isReducedMotion = Boolean(reduceMotion) || isReduceMotionPreferred();

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            dialogLabel: 'Task details',
            dragLabel: 'Move task window',
            resizeLabel: 'Resize task window',
            closeLabel: 'Close',
            subtasksToggle: 'Subtasks',
            archiveLabel: 'Archive task',
            deleteLabel: 'Delete task',
            archiveTitle: 'Archive task',
            archiveSubtitle: 'You can restore it anytime from Archived.',
            archiveConfirm: 'Archive',
            deleteTitle: 'Delete task',
            deleteSubtitle: 'Are you sure you want to permanently delete this task?',
            deleteConfirm: 'Delete',
            cancel: 'Cancel',
            titlePlaceholder: 'Task title',
            descPlaceholder: 'Add a description…',
            statusFieldLabel: 'Status',
            priorityFieldLabel: 'Priority',
            tagFieldLabel: 'Tag',
            tagNoneOption: 'No tag',
            noPriority: 'Priority',
            priorityNoneOption: 'No priority',
            priorityHigh: 'High',
            priorityMedium: 'Medium',
            priorityLow: 'Low',
            tagFallback: 'Tag',
            tagPlaceholder: 'Project or tag',
            postponeChip: 'Postpone',
            postponeAria: 'Postpone due date',
            postponeThisAfternoon: 'This afternoon',
            postponeTomorrow: 'Tomorrow',
            postponeNextWeek: 'Next week',
            postponeNextWeekHint: 'Mon 09:00',
            postponeAnnounced: (label: string) => `Postponed to ${label}`,
            save: 'Save',
            noSubtasks: 'No subtasks yet',
            addSubtask: 'Add subtask',
            editSubtask: 'Edit subtask',
            deleteSubtask: 'Delete subtask',
            moveSubtaskUp: 'Move subtask up',
            moveSubtaskDown: 'Move subtask down',
            subtaskPlaceholder: 'Write a subtask…',
            sourceNoteCaption: 'Source note',
            sourceNoteAction: 'View source note',
            notesPlaceholder: 'Start writing task notes…',
            toolbarLabel: 'Text formatting',
            textStyleLabel: 'Text style',
            blockLabels: { paragraph: 'Text', h1: 'Title', h2: 'Heading' } as const,
            bold: 'Bold',
            italic: 'Italic',
            underline: 'Underline',
            strike: 'Strikethrough',
            bulletList: 'Bullet list',
            orderedList: 'Numbered list',
          }
        : {
            dialogLabel: 'Detalle de tarea',
            dragLabel: 'Mover ventana de tarea',
            resizeLabel: 'Cambiar tamaño de ventana',
            closeLabel: 'Cerrar',
            subtasksToggle: 'Subtareas',
            archiveLabel: 'Archivar tarea',
            deleteLabel: 'Eliminar tarea',
            archiveTitle: 'Archivar tarea',
            archiveSubtitle: 'Podrás recuperarla desde Archivadas.',
            archiveConfirm: 'Archivar',
            deleteTitle: 'Eliminar tarea',
            deleteSubtitle: '¿Estás seguro de que deseas eliminar esta tarea?',
            deleteConfirm: 'Eliminar',
            cancel: 'Cancelar',
            titlePlaceholder: 'Título de la tarea',
            descPlaceholder: 'Añade una descripción…',
            statusFieldLabel: 'Estado',
            priorityFieldLabel: 'Prioridad',
            tagFieldLabel: 'Etiqueta',
            tagNoneOption: 'Sin etiqueta',
            noPriority: 'Prioridad',
            priorityNoneOption: 'Sin prioridad',
            priorityHigh: 'Alta',
            priorityMedium: 'Media',
            priorityLow: 'Baja',
            tagFallback: 'Etiqueta',
            tagPlaceholder: 'Proyecto o etiqueta',
            postponeChip: 'Posponer',
            postponeAria: 'Posponer entrega',
            postponeThisAfternoon: 'Esta tarde',
            postponeTomorrow: 'Mañana',
            postponeNextWeek: 'Próxima semana',
            postponeNextWeekHint: 'Lun 09:00',
            postponeAnnounced: (label: string) => `Pospuesta para ${label}`,
            save: 'Guardar',
            noSubtasks: 'No hay subtareas',
            addSubtask: 'Agregar subtarea',
            editSubtask: 'Editar subtarea',
            deleteSubtask: 'Eliminar subtarea',
            moveSubtaskUp: 'Mover subtarea arriba',
            moveSubtaskDown: 'Mover subtarea abajo',
            subtaskPlaceholder: 'Escribe una subtarea…',
            sourceNoteCaption: 'Nota de origen',
            sourceNoteAction: 'Ver nota de origen',
            notesPlaceholder: 'Empieza a escribir notas de la tarea…',
            toolbarLabel: 'Formato de texto',
            textStyleLabel: 'Estilo de texto',
            blockLabels: { paragraph: 'Texto', h1: 'Título', h2: 'Encabezado' } as const,
            bold: 'Negrita',
            italic: 'Cursiva',
            underline: 'Subrayado',
            strike: 'Tachado',
            bulletList: 'Lista con viñetas',
            orderedList: 'Lista numerada',
          },
    [locale],
  );

  const lastSyncedTaskIdRef = useRef<string | null>(task?.id ?? null);
  const taskId = task?.id ?? null;

  const handleClose = useCallback(() => {
    if (lastOpenTaskIdRef.current !== null && !isMobile) {
      const currentRect = rectRef.current;
      exitOriginRef.current = isReduceMotionPreferred()
        ? null
        : morphOriginFor(lastOpenTaskIdRef.current, {
            x: currentRect.x + dragX.get(),
            y: currentRect.y + dragY.get(),
            width: currentRect.width,
            height: currentRect.height,
          });
    }
    onClose();
  }, [dragX, dragY, isMobile, onClose]);

  // Sync local drafts only when switching to a different task
  useEffect(() => {
    const nextId = task?.id ?? null;
    if (lastSyncedTaskIdRef.current === nextId) {
      return;
    }
    const isSwitchingWhileOpen = lastSyncedTaskIdRef.current !== null && nextId !== null;
    lastSyncedTaskIdRef.current = nextId;
    setConfirmAction(null);
    setTitleDraft(task?.title ?? '');
    setDescDraft(task?.description ?? '');
    setTagDraft(task?.tag ?? '');
    setSubtaskDraft('');
    setEditingSubtaskId(null);
    setEditingSubtaskDraft('');
    setLivePostponeMessage('');
    if (task) {
      setRect(computeInitialRect());
      // Re-center a window the user had dragged away; on first open the
      // morph-in animation owns x/y, so leave them alone.
      if (isSwitchingWhileOpen) {
        dragX.set(0);
        dragY.set(0);
      }
    }
  }, [dragX, dragY, task]);

  // Measure morph origin cleanly in useLayoutEffect (never during render)
  useLayoutEffect(() => {
    if (isMobile) {
      lastOpenTaskIdRef.current = taskId;
      exitOriginRef.current = null;
      return;
    }
    if (taskId === null) {
      if (lastOpenTaskIdRef.current !== null) {
        lastOpenTaskIdRef.current = null;
        setEnterOriginState({ taskId: null, origin: null });
      }
      return;
    }
    const isFreshOpen = lastOpenTaskIdRef.current === null;
    const nextRect = isFreshOpen ? computeInitialRect() : rectRef.current;
    if (isFreshOpen) {
      rectRef.current = nextRect;
      setRect(nextRect);
    }
    const measuredOrigin = isReduceMotionPreferred() ? null : morphOriginFor(taskId, nextRect);
    exitOriginRef.current = measuredOrigin;
    lastOpenTaskIdRef.current = taskId;
    setEnterOriginState({
      taskId,
      origin: isFreshOpen ? measuredOrigin : null,
    });
  }, [isMobile, taskId]);

  // Keep exit morph origin fresh if the user resizes the desktop window
  useLayoutEffect(() => {
    if (isMobile || taskId === null) {
      return;
    }
    exitOriginRef.current = isReduceMotionPreferred() ? null : morphOriginFor(taskId, rect);
  }, [isMobile, rect, taskId]);

  const isDesktopDialogReady =
    !isMobile &&
    task !== null &&
    (enterOriginState.taskId === task.id || lastOpenTaskIdRef.current !== null);

  // Move focus into desktop dialog on open & restore to trigger on close/unmount
  useEffect(() => {
    if (isDesktopDialogReady) {
      if (!wasDesktopOpenRef.current) {
        previouslyFocusedRef.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        wasDesktopOpenRef.current = true;
        const dialogEl = dialogRef.current;
        if (dialogEl && !dialogEl.contains(document.activeElement)) {
          dialogEl.focus({ preventScroll: true });
        }
      }
      return;
    }

    if (wasDesktopOpenRef.current) {
      wasDesktopOpenRef.current = false;
      const prev = previouslyFocusedRef.current;
      previouslyFocusedRef.current = null;
      if (prev?.isConnected) {
        prev.focus({ preventScroll: true });
      }
    }
  }, [isDesktopDialogReady]);

  useEffect(() => {
    return () => {
      if (wasDesktopOpenRef.current) {
        wasDesktopOpenRef.current = false;
        const prev = previouslyFocusedRef.current;
        previouslyFocusedRef.current = null;
        if (prev?.isConnected) {
          prev.focus({ preventScroll: true });
        }
      }
    };
  }, []);

  // Lock background siblings inert + aria-hidden via shared ref-counted modal-inert helper
  useInertBackground(isDesktopDialogReady, portalLayerRef);

  // Move focus to the Cancel button when inline archive/delete confirmation opens,
  // and restore focus to the triggering Archive/Delete control when dismissed.
  useEffect(() => {
    if (confirmAction !== null) {
      previousConfirmActionRef.current = confirmAction;
      if (cancelConfirmBtnRef.current) {
        cancelConfirmBtnRef.current.focus({ preventScroll: true });
        return undefined;
      }
      const frame = window.requestAnimationFrame(() => {
        cancelConfirmBtnRef.current?.focus({ preventScroll: true });
      });
      return () => window.cancelAnimationFrame(frame);
    }

    const dismissedAction = previousConfirmActionRef.current;
    previousConfirmActionRef.current = null;
    if (dismissedAction === null || !task) {
      return undefined;
    }
    const targetBtn = dismissedAction === 'archive' ? archiveBtnRef.current : deleteBtnRef.current;
    if (targetBtn?.isConnected) {
      targetBtn.focus({ preventScroll: true });
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      const delayedBtn =
        dismissedAction === 'archive' ? archiveBtnRef.current : deleteBtnRef.current;
      if (delayedBtn?.isConnected) {
        delayedBtn.focus({ preventScroll: true });
      }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [confirmAction, task]);

  // Move focus to the inline subtask rename input when activated
  useEffect(() => {
    if (editingSubtaskId === null) {
      return undefined;
    }
    const inputEl = subtaskEditInputRef.current;
    if (inputEl) {
      inputEl.focus({ preventScroll: true });
      inputEl.select();
      return undefined;
    }
    const frame = window.requestAnimationFrame(() => {
      subtaskEditInputRef.current?.focus({ preventScroll: true });
      subtaskEditInputRef.current?.select();
    });
    return () => window.cancelAnimationFrame(frame);
  }, [editingSubtaskId]);

  // Desktop Escape + Tab/Shift+Tab focus trap (ignoring Radix popovers outside)
  useEffect(() => {
    if (isMobile || !task || typeof window === 'undefined') {
      return undefined;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) {
        return;
      }
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event, dialogRef.current)) {
          return;
        }
        event.stopPropagation();
        if (editingSubtaskId !== null) {
          setEditingSubtaskId(null);
          setEditingSubtaskDraft('');
        } else if (confirmAction !== null) {
          setConfirmAction(null);
        } else {
          handleClose();
        }
        return;
      }

      if (event.key === 'Tab') {
        const dialogEl = dialogRef.current;
        if (!dialogEl) {
          return;
        }
        const target = event.target instanceof Element ? event.target : null;
        if (target?.closest('[data-radix-popper-content-wrapper], [role="menu"]')) {
          return;
        }
        const trapContainer =
          confirmAction !== null && confirmDialogRef.current ? confirmDialogRef.current : dialogEl;
        const focusables = getFocusableElements(trapContainer);
        if (focusables.length === 0) {
          event.preventDefault();
          dialogEl.focus({ preventScroll: true });
          return;
        }
        const first = focusables[0] as HTMLElement;
        const last = focusables[focusables.length - 1] as HTMLElement;
        const active =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        if (event.shiftKey) {
          if (!active || active === first || !trapContainer.contains(active)) {
            event.preventDefault();
            last.focus();
          }
        } else if (!active || active === last || !trapContainer.contains(active)) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmAction, editingSubtaskId, handleClose, isMobile, task]);

  // Mobile BottomSheet: let Escape cancel subtask rename or inline confirmation before closing sheet
  useEffect(() => {
    if (
      !isMobile ||
      !task ||
      (confirmAction === null && editingSubtaskId === null) ||
      typeof document === 'undefined'
    ) {
      return undefined;
    }
    const handleCaptureKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) {
        return;
      }
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest('[data-radix-popper-content-wrapper], [role="menu"]')) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (editingSubtaskId !== null) {
        setEditingSubtaskId(null);
        setEditingSubtaskDraft('');
      } else if (confirmAction !== null) {
        setConfirmAction(null);
      }
    };
    document.addEventListener('keydown', handleCaptureKeyDown, true);
    return () => document.removeEventListener('keydown', handleCaptureKeyDown, true);
  }, [confirmAction, editingSubtaskId, isMobile, task]);

  // Opening another task while the window is up: the content refocuses in
  // place (no remount, so the notes editor keeps its instance) instead of
  // snapping to the new task.
  const [bodyScope, animateBody] = useAnimate<HTMLDivElement>();
  const shownTaskIdRef = useRef<string | null>(task?.id ?? null);
  useEffect(() => {
    const previousId = shownTaskIdRef.current;
    shownTaskIdRef.current = taskId;
    const body = bodyScope.current;
    if (previousId === null || taskId === null || previousId === taskId || !body) {
      return;
    }
    body.scrollTop = 0;
    if (isReducedMotion) {
      return;
    }
    void animateBody(
      body,
      { opacity: [0.2, 1], y: [6, 0], filter: ['blur(4px)', 'blur(0px)'] },
      { duration: 0.26, ease: [0.22, 1, 0.36, 1] },
    );
  }, [animateBody, bodyScope, isReducedMotion, taskId]);

  // Dragging: the header is the handle; motion owns the gesture, momentum and edge spring.
  const handleDragPointerDown = (event: PointerEvent<HTMLElement>) => {
    if (isMobile || (event.target as HTMLElement).closest('button, input, textarea')) {
      return;
    }
    dragControls.start(event);
  };

  const viewportWidth = typeof window === 'undefined' ? 1280 : window.innerWidth;
  const viewportHeight = typeof window === 'undefined' ? 800 : window.innerHeight;
  const dragConstraints = {
    left: EDGE - rect.x,
    right: Math.max(EDGE - rect.x, viewportWidth - rect.width - EDGE - rect.x),
    top: EDGE - rect.y,
    bottom: Math.max(EDGE - rect.y, viewportHeight - rect.height - EDGE - rect.y),
  };

  // Resizing handlers: mutate dialog DOM width/height directly during drag (0 React re-renders/frame)
  // and commit final rect once on pointerup.
  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originW: rect.width,
      originH: rect.height,
      lastW: rect.width,
      lastH: rect.height,
    };
    setIsResizing(true);
  };

  const handleResizePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const resize = resizeOriginRef.current;
    if (!resize || resize.pointerId !== event.pointerId) {
      return;
    }
    // The visible left/top edge is the resting rect plus the current drag offset.
    const maxW = Math.min(860, window.innerWidth - (rect.x + dragX.get()) - 16);
    const maxH = Math.min(780, window.innerHeight - (rect.y + dragY.get()) - 16);
    const minW = Math.min(MIN_WIDTH, maxW);
    const minH = Math.min(MIN_HEIGHT, maxH);
    const nextW = Math.min(maxW, Math.max(minW, resize.originW + (event.clientX - resize.startX)));
    const nextH = Math.min(maxH, Math.max(minH, resize.originH + (event.clientY - resize.startY)));
    resize.lastW = nextW;
    resize.lastH = nextH;
    const dialogEl = dialogRef.current;
    if (dialogEl) {
      dialogEl.style.width = `${nextW}px`;
      dialogEl.style.height = `${nextH}px`;
    }
  };

  const handleResizePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    const resize = resizeOriginRef.current;
    if (resize?.pointerId === event.pointerId) {
      const { lastW, lastH } = resize;
      resizeOriginRef.current = null;
      setRect((curr) =>
        curr.width === lastW && curr.height === lastH
          ? curr
          : { ...curr, width: lastW, height: lastH },
      );
      setIsResizing(false);
    }
  };

  const startEditingSubtask = (sub: WorkspaceTaskSubtask) => {
    if (!onUpdateSubtask) {
      return;
    }
    setEditingSubtaskId(sub.id);
    setEditingSubtaskDraft(sub.title);
  };

  const cancelSubtaskEdit = () => {
    setEditingSubtaskId(null);
    setEditingSubtaskDraft('');
  };

  const commitSubtaskEdit = (sub: WorkspaceTaskSubtask) => {
    if (!task) {
      return;
    }
    const clean = editingSubtaskDraft.trim();
    if (clean.length > 0 && clean !== sub.title) {
      onUpdateSubtask?.(task.id, sub.id, clean);
    }
    setEditingSubtaskId(null);
    setEditingSubtaskDraft('');
  };

  if (typeof document === 'undefined') {
    return null;
  }

  const renderInspectorContent = (activeTask: WorkspaceTaskItem) => {
    const statusMeta = getTaskStatusPresentation(activeTask.status, locale);
    const priorityMeta = activeTask.priority
      ? getPriorityPresentation(activeTask.priority, locale)
      : null;

    const handleAddSubtaskSubmit = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      const clean = subtaskDraft.trim();
      if (!clean) {
        return;
      }
      onAddSubtask(activeTask.id, clean);
      setSubtaskDraft('');
    };

    const handleSaveTag = (event: FormEvent<HTMLFormElement>) => {
      event.preventDefault();
      onUpdateTask(activeTask.id, { tag: tagDraft.trim() || null });
      setTagPopoverOpen(false);
    };

    const afternoonPreview = computeQuickPostponeTarget('this_afternoon', locale);

    const handleSelectPostpone = (preset: QuickPostponePreset, presetLabel: string) => {
      const target = computeQuickPostponeTarget(preset, locale);
      if (onPostponeTask) {
        onPostponeTask(activeTask, preset, target);
      } else {
        onUpdateTask(activeTask.id, {
          dueLabel: target.dueLabel,
          dueTime: target.dueTime,
        });
      }
      setLivePostponeMessage(copy.postponeAnnounced(presetLabel));
    };

    const sourceNoteId = activeTask.noteId?.trim() || null;
    const sourceNoteHref = sourceNoteId ? `/notes?note=${encodeURIComponent(sourceNoteId)}` : null;

    const handleOpenSourceNote = (clickEvent: ReactMouseEvent<HTMLAnchorElement>) => {
      if (!sourceNoteId || isModifiedNavigationClick(clickEvent)) {
        return;
      }
      if (router) {
        clickEvent.preventDefault();
        handleClose();
        router.push('/notes', { query: { note: sourceNoteId } });
      } else {
        handleClose();
      }
    };

    const canReorderSubtasks = activeTask.subtasks.length > 1;
    const handleMoveSubtask = (index: number, delta: -1 | 1) => {
      const targetIndex = index + delta;
      if (targetIndex < 0 || targetIndex >= activeTask.subtasks.length) {
        return;
      }
      const nextSubtasks = [...activeTask.subtasks];
      const [moved] = nextSubtasks.splice(index, 1);
      if (!moved) {
        return;
      }
      nextSubtasks.splice(targetIndex, 0, moved);
      if (onReorderSubtasks) {
        onReorderSubtasks(activeTask.id, nextSubtasks);
      } else {
        onUpdateTask(activeTask.id, { subtasks: nextSubtasks });
      }
      if (
        (delta === -1 && targetIndex === 0) ||
        (delta === 1 && targetIndex === nextSubtasks.length - 1)
      ) {
        const fallbackDir = delta === -1 ? 'down' : 'up';
        window.requestAnimationFrame(() => {
          const root = bodyScope.current ?? dialogRef.current;
          if (!root) {
            return;
          }
          const buttons = root.querySelectorAll<HTMLButtonElement>('[data-subtask-reorder-id]');
          const nextFocus = Array.from(buttons).find(
            (btn) =>
              btn.dataset.subtaskReorderId === moved.id &&
              btn.dataset.subtaskReorderDir === fallbackDir &&
              !btn.disabled,
          );
          nextFocus?.focus({ preventScroll: true });
        });
      }
    };

    return (
      <>
        {!isMobile && !isReducedMotion ? (
          <RadialReveal key={activeTask.id} delay={0.06} origin="center" />
        ) : null}

        {/* Nested 32px hero card: draggable top bar + title + interactive hole/filled TaskChips + description */}
        <div className="cedar-task-inspector__hero-card">
          <header
            className="cedar-task-inspector__header"
            aria-label={isMobile ? copy.dialogLabel : copy.dragLabel}
            onPointerDown={isMobile ? undefined : handleDragPointerDown}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {confirmAction !== null ? (
                <m.div
                  ref={confirmDialogRef}
                  key={confirmAction}
                  role="alertdialog"
                  aria-modal="true"
                  aria-labelledby={confirmTitleId}
                  aria-describedby={confirmDescId}
                  layoutId={isReducedMotion ? undefined : confirmMorphId(confirmAction)}
                  className="cedar-task-inspector__confirm"
                  data-testid={`task-confirm-${confirmAction}`}
                  data-confirm-action={confirmAction}
                  style={{ borderRadius: 18 }}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={
                    isReducedMotion
                      ? { duration: 0.1 }
                      : { layout: MORPH_SPRING, opacity: { duration: 0.16 } }
                  }
                >
                  <div className="cedar-task-inspector__confirm-copy">
                    <strong id={confirmTitleId} className="cedar-task-inspector__confirm-title">
                      {confirmAction === 'archive' ? copy.archiveTitle : copy.deleteTitle}
                    </strong>
                    <span id={confirmDescId} className="cedar-task-inspector__confirm-sub">
                      {confirmAction === 'archive' ? copy.archiveSubtitle : copy.deleteSubtitle}
                    </span>
                  </div>
                  <div className="cedar-task-inspector__confirm-actions">
                    <Button
                      ref={cancelConfirmBtnRef}
                      variant="ghost"
                      size="sm"
                      pill
                      onClick={() => setConfirmAction(null)}
                    >
                      {copy.cancel}
                    </Button>
                    <Button
                      variant={confirmAction === 'delete' ? 'danger' : 'primary'}
                      size="sm"
                      pill
                      onClick={() => {
                        previousConfirmActionRef.current = null;
                        if (confirmAction === 'archive') {
                          onArchiveTask(activeTask.id);
                        } else {
                          onDeleteTask(activeTask.id);
                        }
                        setConfirmAction(null);
                        handleClose();
                      }}
                    >
                      {confirmAction === 'archive' ? copy.archiveConfirm : copy.deleteConfirm}
                    </Button>
                  </div>
                </m.div>
              ) : (
                <m.div
                  key="bar"
                  className="cedar-task-inspector__bar"
                  initial={isReducedMotion ? { opacity: 0 } : { opacity: 0, filter: 'blur(4px)' }}
                  animate={isReducedMotion ? { opacity: 1 } : { opacity: 1, filter: 'blur(0px)' }}
                  exit={isReducedMotion ? { opacity: 0 } : { opacity: 0, filter: 'blur(4px)' }}
                  transition={{ duration: isReducedMotion ? 0.1 : 0.16 }}
                >
                  <div className="cedar-task-inspector__bar-start">
                    <button
                      type="button"
                      aria-label={copy.closeLabel}
                      title={copy.closeLabel}
                      className="cedar-task-inspector__icon-btn cedar-pressable"
                      onClick={handleClose}
                    >
                      <X size={15} strokeWidth={1.65} aria-hidden="true" />
                    </button>
                    {!isMobile ? (
                      <span className="cedar-task-inspector__grip" aria-hidden="true">
                        <GripHorizontal size={15} strokeWidth={1.6} />
                      </span>
                    ) : null}
                  </div>

                  <div className="cedar-task-inspector__actions">
                    <button
                      type="button"
                      aria-pressed={showSubtasks}
                      data-active={showSubtasks ? 'true' : undefined}
                      className="cedar-task-inspector__action-pill cedar-pressable"
                      onClick={() => setShowSubtasks((v) => !v)}
                    >
                      <ListChecks size={14} strokeWidth={1.55} aria-hidden="true" />
                      <span>{copy.subtasksToggle}</span>
                    </button>

                    <button
                      ref={archiveBtnRef}
                      type="button"
                      aria-label={copy.archiveLabel}
                      title={copy.archiveLabel}
                      className="cedar-task-inspector__icon-btn cedar-pressable"
                      onClick={() => setConfirmAction('archive')}
                    >
                      {!isReducedMotion ? (
                        <MorphGhost layoutId={confirmMorphId('archive')} radius={18} />
                      ) : null}
                      <Archive size={15} strokeWidth={1.55} aria-hidden="true" />
                    </button>

                    <button
                      ref={deleteBtnRef}
                      type="button"
                      aria-label={copy.deleteLabel}
                      title={copy.deleteLabel}
                      className="cedar-task-inspector__icon-btn cedar-task-inspector__icon-btn--danger cedar-pressable"
                      onClick={() => setConfirmAction('delete')}
                    >
                      {!isReducedMotion ? (
                        <MorphGhost layoutId={confirmMorphId('delete')} radius={18} />
                      ) : null}
                      <Trash2 size={15} strokeWidth={1.55} aria-hidden="true" />
                    </button>
                  </div>
                </m.div>
              )}
            </AnimatePresence>
          </header>

          <input
            ref={titleInputRef}
            type="text"
            enterKeyHint="done"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={titleDraft}
            onChange={(event) => {
              const val = event.currentTarget.value;
              setTitleDraft(val);
              if (val.trim().length > 0) {
                onUpdateTask(activeTask.id, { title: val });
              }
            }}
            onBlur={() => {
              if (titleDraft.trim().length === 0) {
                setTitleDraft(activeTask.title);
              }
            }}
            className="cedar-task-inspector__title-input"
          />

          {/* Interactive metadata chip row with filled tonal pills and hollow + hole pills */}
          <div className="cedar-task-inspector__chips">
            {/* Status */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`${copy.statusFieldLabel}: ${statusMeta.label}`}
                  className="cedar-picker-trigger cedar-pressable"
                  data-selected="true"
                >
                  <Badge size="sm" tone={statusMeta.tone} dot>
                    {statusMeta.label}
                  </Badge>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {(['pending', 'in_progress', 'done'] as const).map((statusOption) => {
                  const meta = getTaskStatusPresentation(statusOption, locale);
                  return (
                    <DropdownMenuItem
                      key={statusOption}
                      selected={activeTask.status === statusOption}
                      icon={
                        activeTask.status === statusOption ? (
                          <Check size={14} strokeWidth={1.75} />
                        ) : undefined
                      }
                      onSelect={() => onUpdateTask(activeTask.id, { status: statusOption })}
                    >
                      {meta.label}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Priority */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`${copy.priorityFieldLabel}: ${priorityMeta ? priorityMeta.label : copy.priorityNoneOption}`}
                  data-selected={priorityMeta ? 'true' : undefined}
                  data-hole={!priorityMeta ? 'true' : undefined}
                  className="cedar-picker-trigger cedar-pressable"
                >
                  {priorityMeta ? (
                    <Flag size={13} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
                  )}
                  <span>{priorityMeta ? priorityMeta.label : copy.noPriority}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                {(
                  [
                    [null, copy.priorityNoneOption],
                    ['high', copy.priorityHigh],
                    ['medium', copy.priorityMedium],
                    ['low', copy.priorityLow],
                  ] as const
                ).map(([prioVal, prioLabel]) => (
                  <DropdownMenuItem
                    key={prioVal ?? 'none'}
                    selected={activeTask.priority === prioVal}
                    icon={
                      activeTask.priority === prioVal ? (
                        <Check size={14} strokeWidth={1.75} />
                      ) : undefined
                    }
                    onSelect={() => onUpdateTask(activeTask.id, { priority: prioVal })}
                  >
                    {prioLabel}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            {/* Tag / Project */}
            <Popover open={tagPopoverOpen} onOpenChange={setTagPopoverOpen}>
              <PopoverTrigger asChild>
                <button
                  type="button"
                  aria-label={`${copy.tagFieldLabel}: ${activeTask.tag || copy.tagNoneOption}`}
                  data-selected={activeTask.tag ? 'true' : undefined}
                  data-hole={!activeTask.tag ? 'true' : undefined}
                  className="cedar-picker-trigger cedar-pressable"
                >
                  {activeTask.tag ? (
                    <Tag size={13} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
                  )}
                  <span>{activeTask.tag || copy.tagFallback}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" width="sm" compact>
                <form className="cedar-task-inspector__tag-form" onSubmit={handleSaveTag}>
                  <Input
                    size="sm"
                    autoComplete="off"
                    enterKeyHint="done"
                    aria-label={copy.tagPlaceholder}
                    placeholder={copy.tagPlaceholder}
                    value={tagDraft}
                    onChange={(event) => setTagDraft(event.currentTarget.value)}
                  />
                  <Button type="submit" variant="primary" size="sm" pill>
                    {copy.save}
                  </Button>
                </form>
              </PopoverContent>
            </Popover>

            {/* Interactive 3-Stage Calendar Date Picker */}
            <DatePickerPopover
              value={activeTask.dueLabel ?? ''}
              onChange={(nextLabel) => onUpdateTask(activeTask.id, { dueLabel: nextLabel || null })}
              locale={locale}
              leadingIcon={
                activeTask.dueLabel ? undefined : (
                  <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
                )
              }
            />

            {/* Interactive Dual-Ring SVG Analog Clock Time Picker */}
            <TimePickerPopover
              value={activeTask.dueTime ?? ''}
              onChange={(nextTime) => onUpdateTask(activeTask.id, { dueTime: nextTime || null })}
              locale={locale}
              leadingIcon={
                activeTask.dueTime ? undefined : (
                  <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
                )
              }
            />

            {/* 1-Click Quick Postpone */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={copy.postponeAria}
                  data-hole="true"
                  className="cedar-picker-trigger cedar-pressable"
                >
                  <CalendarClock size={13} strokeWidth={1.5} aria-hidden="true" />
                  <span>{copy.postponeChip}</span>
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  shortcut={afternoonPreview.dueTime}
                  onSelect={() =>
                    handleSelectPostpone('this_afternoon', copy.postponeThisAfternoon)
                  }
                >
                  {copy.postponeThisAfternoon}
                </DropdownMenuItem>
                <DropdownMenuItem
                  shortcut="09:00"
                  onSelect={() => handleSelectPostpone('tomorrow', copy.postponeTomorrow)}
                >
                  {copy.postponeTomorrow}
                </DropdownMenuItem>
                <DropdownMenuItem
                  shortcut={copy.postponeNextWeekHint}
                  onSelect={() => handleSelectPostpone('next_week', copy.postponeNextWeek)}
                >
                  {copy.postponeNextWeek}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
          {livePostponeMessage ? (
            <output aria-live="polite" className="sr-only">
              {livePostponeMessage}
            </output>
          ) : null}

          <textarea
            rows={2}
            aria-label={copy.descPlaceholder}
            placeholder={copy.descPlaceholder}
            value={descDraft}
            onChange={(event) => {
              const val = event.currentTarget.value;
              setDescDraft(val);
              onUpdateTask(activeTask.id, { description: val.trim() || null });
            }}
            className="cedar-task-inspector__desc-input"
          />

          {sourceNoteHref ? (
            <div className="cedar-task-inspector__source" data-testid="task-detail-source-note">
              <span className="cedar-task-inspector__source-caption">{copy.sourceNoteCaption}</span>
              {activeTask.sourceQuote ? (
                <blockquote className="cedar-task-inspector__source-quote">
                  “{activeTask.sourceQuote}”
                </blockquote>
              ) : null}
              <a
                href={sourceNoteHref}
                className="cedar-task-inspector__source-link cedar-pressable"
                onClick={handleOpenSourceNote}
              >
                <FileText size={14} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.sourceNoteAction}</span>
                <ArrowUpRight size={14} strokeWidth={1.5} aria-hidden="true" />
              </a>
            </div>
          ) : null}
        </div>

        {/* Connected external L-curve subtasks tree (CSS Grid disclosure wrapper) */}
        <div
          className="cedar-task-inspector__subtasks-grid"
          data-open={showSubtasks ? 'true' : 'false'}
          aria-hidden={!showSubtasks}
          inert={!showSubtasks}
        >
          <div className="cedar-task-inspector__subtasks-inner">
            <section className="cedar-task-inspector__subtasks" aria-label={copy.subtasksToggle}>
              {activeTask.subtasks.length === 0 ? (
                <div className="cedar-task-inspector__subtasks-empty">
                  <ListChecks size={15} strokeWidth={1.5} aria-hidden="true" />
                  <span>{copy.noSubtasks}</span>
                </div>
              ) : (
                <LayoutGroup id={subtaskHoverScope}>
                  <ul
                    className="cedar-task-inspector__subtasks-list"
                    onPointerLeave={() => setHoveredSubtaskId(null)}
                  >
                    {activeTask.subtasks.map((sub, subIndex) => {
                      const isEditingSubtask = editingSubtaskId === sub.id;
                      const isFirstSubtask = subIndex === 0;
                      const isLastSubtask = subIndex === activeTask.subtasks.length - 1;
                      return (
                        <li
                          key={sub.id}
                          className="cedar-task-inspector__subtask-row"
                          onPointerEnter={(event) => {
                            if (event.pointerType === 'mouse') {
                              setHoveredSubtaskId(sub.id);
                            }
                          }}
                        >
                          <AnimatePresence>
                            {hoveredSubtaskId === sub.id && !isReducedMotion ? (
                              <HoverHighlight layoutId="inspector-subtask-hover" radius={14} />
                            ) : null}
                          </AnimatePresence>

                          {isEditingSubtask ? (
                            <div className="cedar-task-inspector__subtask-edit">
                              <Checkbox
                                checked={sub.completed}
                                strikethroughOnChecked
                                onCheckedChange={() => onToggleSubtask(activeTask.id, sub.id)}
                                aria-label={sub.title}
                                className="cedar-task-card__checkbox-only"
                              />
                              <input
                                ref={subtaskEditInputRef}
                                type="text"
                                autoComplete="off"
                                enterKeyHint="done"
                                aria-label={`${copy.editSubtask}: ${sub.title}`}
                                value={editingSubtaskDraft}
                                className="cedar-task-inspector__subtask-input cedar-task-inspector__subtask-edit-input"
                                onChange={(event) =>
                                  setEditingSubtaskDraft(event.currentTarget.value)
                                }
                                onBlur={() => commitSubtaskEdit(sub)}
                                onKeyDown={(event) => {
                                  if (
                                    event.key === 'Enter' &&
                                    !event.nativeEvent.isComposing &&
                                    event.keyCode !== 229
                                  ) {
                                    event.preventDefault();
                                    commitSubtaskEdit(sub);
                                  } else if (event.key === 'Escape') {
                                    event.preventDefault();
                                    event.stopPropagation();
                                    cancelSubtaskEdit();
                                  }
                                }}
                              />
                            </div>
                          ) : (
                            <>
                              <Checkbox
                                checked={sub.completed}
                                strikethroughOnChecked
                                onCheckedChange={() => onToggleSubtask(activeTask.id, sub.id)}
                                label={
                                  onUpdateSubtask ? (
                                    <span
                                      onDoubleClick={(event) => {
                                        event.preventDefault();
                                        event.stopPropagation();
                                        startEditingSubtask(sub);
                                      }}
                                    >
                                      {sub.title}
                                    </span>
                                  ) : (
                                    sub.title
                                  )
                                }
                              />
                              {canReorderSubtasks || onUpdateSubtask || onDeleteSubtask ? (
                                <div className="cedar-task-inspector__subtask-actions">
                                  {canReorderSubtasks ? (
                                    <>
                                      <IconButton
                                        variant="ghost"
                                        size="sm"
                                        disabled={isFirstSubtask}
                                        data-subtask-reorder-id={sub.id}
                                        data-subtask-reorder-dir="up"
                                        aria-label={`${copy.moveSubtaskUp}: ${sub.title}`}
                                        title={copy.moveSubtaskUp}
                                        icon={<ArrowUp size={13} strokeWidth={1.5} />}
                                        className="cedar-task-card__tool-btn"
                                        onClick={() => handleMoveSubtask(subIndex, -1)}
                                      />
                                      <IconButton
                                        variant="ghost"
                                        size="sm"
                                        disabled={isLastSubtask}
                                        data-subtask-reorder-id={sub.id}
                                        data-subtask-reorder-dir="down"
                                        aria-label={`${copy.moveSubtaskDown}: ${sub.title}`}
                                        title={copy.moveSubtaskDown}
                                        icon={<ArrowDown size={13} strokeWidth={1.5} />}
                                        className="cedar-task-card__tool-btn"
                                        onClick={() => handleMoveSubtask(subIndex, 1)}
                                      />
                                    </>
                                  ) : null}
                                  {onUpdateSubtask ? (
                                    <IconButton
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`${copy.editSubtask}: ${sub.title}`}
                                      title={copy.editSubtask}
                                      icon={<Pencil size={13} strokeWidth={1.5} />}
                                      className="cedar-task-card__tool-btn"
                                      onClick={() => startEditingSubtask(sub)}
                                    />
                                  ) : null}
                                  {onDeleteSubtask ? (
                                    <IconButton
                                      variant="ghost"
                                      size="sm"
                                      aria-label={`${copy.deleteSubtask}: ${sub.title}`}
                                      title={copy.deleteSubtask}
                                      icon={<Trash2 size={13} strokeWidth={1.5} />}
                                      className="cedar-task-card__tool-btn"
                                      onClick={() => onDeleteSubtask(activeTask.id, sub.id)}
                                    />
                                  ) : null}
                                </div>
                              ) : null}
                            </>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </LayoutGroup>
              )}

              <form className="cedar-task-inspector__add-subtask" onSubmit={handleAddSubtaskSubmit}>
                <input
                  type="text"
                  autoComplete="off"
                  enterKeyHint="done"
                  aria-label={copy.subtaskPlaceholder}
                  placeholder={copy.subtaskPlaceholder}
                  value={subtaskDraft}
                  onChange={(event) => setSubtaskDraft(event.currentTarget.value)}
                  className="cedar-task-inspector__subtask-input"
                />
                <button
                  type="submit"
                  disabled={!subtaskDraft.trim()}
                  className="cedar-task-inspector__subtask-submit cedar-pressable"
                >
                  <Plus size={14} strokeWidth={1.7} aria-hidden="true" />
                  <span>{copy.addSubtask}</span>
                </button>
              </form>
            </section>
          </div>
        </div>

        {/* Embedded Mini TipTap Rich-Text Note (lazy-loaded only while modal is open) */}
        <Suspense
          fallback={
            <div className="cedar-task-inspector__editor" aria-busy="true">
              <div className="cedar-task-inspector__editor-canvas" />
            </div>
          }
        >
          <LazyTaskDetailRichNoteEditor
            taskId={activeTask.id}
            notes={activeTask.notes ?? ''}
            copy={copy}
            onChangeNotes={(id, nextNotes) => onUpdateTask(id, { notes: nextNotes })}
          />
        </Suspense>
      </>
    );
  };

  if (isMobile) {
    return (
      <BottomSheet
        open={task !== null}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            handleClose();
          }
        }}
        title={copy.dialogLabel}
        hideTitle
        showCloseButton={false}
        showHandle
        dismissible
        closeLabel={copy.closeLabel}
        className="cedar-task-inspector__sheet"
      >
        {task ? (
          <div
            ref={bodyScope}
            data-testid="task-detail-modal"
            className="cedar-task-inspector__body cedar-task-inspector__body--sheet cedar-scroll-contain"
          >
            {renderInspectorContent(task)}
          </div>
        ) : null}
      </BottomSheet>
    );
  }

  const modalNode =
    isDesktopDialogReady && task ? (
      <m.dialog
        ref={dialogRef}
        key="task-inspector"
        open
        tabIndex={-1}
        aria-modal="true"
        aria-label={copy.dialogLabel}
        data-testid="task-detail-modal"
        data-dragging={isDragging ? 'true' : undefined}
        data-resizing={isResizing ? 'true' : undefined}
        className="cedar-task-inspector"
        custom={enterOriginState.origin}
        variants={INSPECTOR_VARIANTS}
        initial="hidden"
        animate="shown"
        exit="gone"
        drag
        dragListener={false}
        dragControls={dragControls}
        dragConstraints={dragConstraints}
        dragElastic={0.12}
        dragMomentum
        dragTransition={{ power: 0.24, timeConstant: 240, bounceStiffness: 420, bounceDamping: 32 }}
        onDragStart={() => setIsDragging(true)}
        onDragEnd={() => setIsDragging(false)}
        style={{
          left: `${rect.x}px`,
          top: `${rect.y}px`,
          width: `${rect.width}px`,
          height: `${rect.height}px`,
          x: dragX,
          y: dragY,
          transformOrigin: '0 0',
        }}
      >
        {/* ── Scrollable squircle-in-squircle content: nested hero card, subtasks tree, nested TipTap note card ── */}
        <div ref={bodyScope} className="cedar-task-inspector__body cedar-scroll-contain">
          {renderInspectorContent(task)}
        </div>

        {/* Bottom-right resize grip */}
        <div
          aria-hidden="true"
          className="cedar-task-inspector__resize-handle"
          onPointerDown={handleResizePointerDown}
          onPointerMove={handleResizePointerMove}
          onPointerUp={handleResizePointerEnd}
          onPointerCancel={handleResizePointerEnd}
        />
      </m.dialog>
    ) : null;

  return createPortal(
    <AnimatePresence custom={exitOriginRef.current}>
      {isDesktopDialogReady && task ? (
        <div
          ref={portalLayerRef}
          key="task-inspector-layer"
          className="cedar-task-inspector__layer"
        >
          <m.div
            ref={scrimRef}
            key="task-inspector-scrim"
            aria-hidden="true"
            className="cedar-task-inspector__scrim"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: isReducedMotion ? 0.1 : 0.22, ease: [0.22, 1, 0.36, 1] }}
            onPointerDown={() => {
              scrimBlockedByPopperRef.current = Boolean(
                document.querySelector('[data-radix-popper-content-wrapper], [role="menu"]'),
              );
            }}
            onClick={() => {
              if (scrimBlockedByPopperRef.current) {
                scrimBlockedByPopperRef.current = false;
                return;
              }
              handleClose();
            }}
          />
          {modalNode}
        </div>
      ) : null}
    </AnimatePresence>,
    document.body,
  );
}
