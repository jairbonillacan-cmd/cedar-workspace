import {
  Badge,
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
  cn,
} from '@cedar/ui';
import Placeholder from '@tiptap/extension-placeholder';
import { EditorContent, useEditor, useEditorState } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {
  Archive,
  Bold,
  Check,
  ChevronDown,
  Flag,
  GripHorizontal,
  Heading1,
  Heading2,
  Italic,
  List,
  ListChecks,
  ListOrdered,
  Plus,
  Strikethrough,
  Tag,
  Trash2,
  Type,
  Underline as UnderlineIcon,
  X,
} from 'lucide-react';
import {
  AnimatePresence,
  type Variants,
  motion,
  useAnimate,
  useDragControls,
  useMotionValue,
  useReducedMotionConfig,
} from 'motion/react';
import {
  type FormEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { MorphGhost, RadialReveal } from '../../components/morph';
import { MORPH_SPRING, liquidMorphEase } from '../../components/morph-motion';
import { isEscapeOwnedByLayerAbove } from '../../lib/escape-layer';
import { DatePickerPopover, TimePickerPopover } from './DateTimePickers';
import { editorJsonToMarkdown, markdownToEditorHtml } from './noteMarkdown';
import {
  type UpdateWorkspaceTaskPatch,
  type WorkspaceTaskItem,
  type WorkspaceTaskPriority,
  type WorkspaceTaskStatus,
  getPriorityPresentation,
  getTaskStatusPresentation,
} from './useWorkspaceTasks';

export interface TaskDetailModalProps {
  readonly task: WorkspaceTaskItem | null;
  readonly locale: 'es' | 'en';
  readonly onClose: () => void;
  readonly onUpdateTask: (taskId: string, patch: UpdateWorkspaceTaskPatch) => void;
  readonly onToggleSubtask: (taskId: string, subtaskId: string) => void;
  readonly onAddSubtask: (taskId: string, title: string) => void;
  readonly onArchiveTask: (taskId: string) => void;
  readonly onDeleteTask: (taskId: string) => void;
}

type ConfirmAction = null | 'archive' | 'delete';
type MiniBlockKind = 'paragraph' | 'h1' | 'h2';

const DEFAULT_WIDTH = 496;
const DEFAULT_HEIGHT = 576;
const MIN_WIDTH = 360;
const MIN_HEIGHT = 380;

function computeInitialRect(): { x: number; y: number; width: number; height: number } {
  if (typeof window === 'undefined') {
    return { x: 160, y: 96, width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT };
  }
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, window.innerWidth - 32));
  const height = Math.min(DEFAULT_HEIGHT, Math.max(MIN_HEIGHT, window.innerHeight - 64));
  const x = Math.max(16, Math.round((window.innerWidth - width) / 2));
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
  hidden: (origin: MorphOrigin | null) =>
    origin
      ? { opacity: 0, x: origin.x, y: origin.y, scale: origin.scale, filter: 'blur(14px)' }
      : { opacity: 0, x: 0, y: 14, scale: 0.95, filter: 'blur(16px)' },
  shown: {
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
  gone: (origin: MorphOrigin | null) =>
    origin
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
  onToggleSubtask,
  onAddSubtask,
  onArchiveTask,
  onDeleteTask,
}: TaskDetailModalProps): ReactNode {
  const [rect, setRect] = useState(computeInitialRect);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [titleDraft, setTitleDraft] = useState(task?.title ?? '');
  const [descDraft, setDescDraft] = useState(task?.description ?? '');
  const [tagDraft, setTagDraft] = useState(task?.tag ?? '');
  const [tagPopoverOpen, setTagPopoverOpen] = useState(false);
  const [showSubtasks, setShowSubtasks] = useState(true);
  const [subtaskDraft, setSubtaskDraft] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const [isResizing, setIsResizing] = useState(false);

  // Drag is a transform offset (x/y) on top of the resting rect, so motion can
  // throw it with momentum and spring it back from the viewport edges.
  const dragX = useMotionValue(0);
  const dragY = useMotionValue(0);
  const dragControls = useDragControls();

  // Morph origin: measured once when a task opens, and again when it closes.
  const enterOriginRef = useRef<{ taskId: string | null; origin: MorphOrigin | null }>({
    taskId: null,
    origin: null,
  });
  const lastOpenTaskIdRef = useRef<string | null>(null);
  const exitOriginRef = useRef<MorphOrigin | null>(null);

  const resizeOriginRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originW: number;
    originH: number;
  } | null>(null);

  const taskIdRef = useRef<string | null>(task?.id ?? null);
  taskIdRef.current = task?.id ?? null;

  const lastNotesRef = useRef<{ taskId: string | null; notes: string }>({
    taskId: task?.id ?? null,
    notes: task?.notes ?? '',
  });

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
            noPriority: 'Priority',
            priorityNoneOption: 'No priority',
            priorityHigh: 'High',
            priorityMedium: 'Medium',
            priorityLow: 'Low',
            tagFallback: 'Tag',
            tagPlaceholder: 'Project or tag',
            save: 'Save',
            noSubtasks: 'No subtasks yet',
            addSubtask: 'Add subtask',
            subtaskPlaceholder: 'Write a subtask…',
            notesPlaceholder: 'Start writing task notes…',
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
            noPriority: 'Prioridad',
            priorityNoneOption: 'Sin prioridad',
            priorityHigh: 'Alta',
            priorityMedium: 'Media',
            priorityLow: 'Baja',
            tagFallback: 'Etiqueta',
            tagPlaceholder: 'Proyecto o etiqueta',
            save: 'Guardar',
            noSubtasks: 'No hay subtareas',
            addSubtask: 'Agregar subtarea',
            subtaskPlaceholder: 'Escribe una subtarea…',
            notesPlaceholder: 'Empieza a escribir notas de la tarea…',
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

  const notesPlaceholderRef = useRef(copy.notesPlaceholder);
  notesPlaceholderRef.current = copy.notesPlaceholder;

  const onUpdateTaskRef = useRef(onUpdateTask);
  onUpdateTaskRef.current = onUpdateTask;

  const lastSyncedTaskIdRef = useRef<string | null>(task?.id ?? null);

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

  // Close on Escape (cancels inline confirmation first, then closes window)
  useEffect(() => {
    if (!task || typeof window === 'undefined') {
      return;
    }
    const handleKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isEscapeOwnedByLayerAbove(event)) {
          return;
        }
        event.stopPropagation();
        if (confirmAction !== null) {
          setConfirmAction(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [confirmAction, onClose, task]);

  // Opening another task while the window is up: the content refocuses in
  // place (no remount, so the notes editor keeps its instance) instead of
  // snapping to the new task.
  const [bodyScope, animateBody] = useAnimate<HTMLDivElement>();
  const reduceMotion = useReducedMotionConfig();
  const shownTaskIdRef = useRef<string | null>(task?.id ?? null);
  const taskId = task?.id ?? null;
  useEffect(() => {
    const previousId = shownTaskIdRef.current;
    shownTaskIdRef.current = taskId;
    const body = bodyScope.current;
    if (previousId === null || taskId === null || previousId === taskId || !body) {
      return;
    }
    body.scrollTop = 0;
    if (reduceMotion) {
      return;
    }
    void animateBody(
      body,
      { opacity: [0.2, 1], y: [6, 0], filter: ['blur(4px)', 'blur(0px)'] },
      { duration: 0.26, ease: [0.22, 1, 0.36, 1] },
    );
  }, [animateBody, bodyScope, reduceMotion, taskId]);

  const miniEditor = useEditor(
    {
      extensions: [
        StarterKit.configure({
          heading: { levels: [1, 2] },
          code: false,
          codeBlock: false,
          horizontalRule: false,
          link: false,
        }),
        Placeholder.configure({
          placeholder: () => notesPlaceholderRef.current,
          showOnlyCurrent: true,
        }),
      ],
      content: markdownToEditorHtml(task?.notes ?? ''),
      immediatelyRender: true,
      editorProps: {
        attributes: {
          role: 'textbox',
          'aria-multiline': 'true',
          'aria-label': copy.notesPlaceholder,
          class: 'cedar-tiptap cedar-tiptap--mini',
        },
      },
      onUpdate({ editor: instance }) {
        const currentId = taskIdRef.current;
        if (!currentId) {
          return;
        }
        const md = editorJsonToMarkdown(instance.getJSON());
        lastNotesRef.current = { taskId: currentId, notes: md };
        onUpdateTaskRef.current(currentId, { notes: md || null });
      },
    },
    [],
  );

  useEffect(() => {
    if (!miniEditor || miniEditor.isDestroyed) {
      return;
    }
    const nextNotes = task?.notes ?? '';
    const nextId = task?.id ?? null;
    if (lastNotesRef.current.taskId === nextId && lastNotesRef.current.notes === nextNotes) {
      return;
    }
    lastNotesRef.current = { taskId: nextId, notes: nextNotes };
    miniEditor.commands.setContent(markdownToEditorHtml(nextNotes), { emitUpdate: false });
  }, [miniEditor, task?.id, task?.notes]);

  const miniToolbarState = useEditorState({
    editor: miniEditor,
    selector: ({ editor: active }) => {
      if (!active) {
        return {
          block: 'paragraph' as MiniBlockKind,
          bold: false,
          italic: false,
          underline: false,
          strike: false,
          bulletList: false,
          orderedList: false,
        };
      }
      let block: MiniBlockKind = 'paragraph';
      if (active.isActive('heading', { level: 1 })) {
        block = 'h1';
      } else if (active.isActive('heading', { level: 2 })) {
        block = 'h2';
      }
      return {
        block,
        bold: active.isActive('bold'),
        italic: active.isActive('italic'),
        underline: active.isActive('underline'),
        strike: active.isActive('strike'),
        bulletList: active.isActive('bulletList'),
        orderedList: active.isActive('orderedList'),
      };
    },
  }) ?? {
    block: 'paragraph' as MiniBlockKind,
    bold: false,
    italic: false,
    underline: false,
    strike: false,
    bulletList: false,
    orderedList: false,
  };

  const keepFocus = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  // Dragging: the header is the handle; motion owns the gesture, momentum and edge spring.
  const handleDragPointerDown = (event: PointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest('button, input, textarea')) {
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

  // Resizing handlers
  const handleResizePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    resizeOriginRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originW: rect.width,
      originH: rect.height,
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
    const nextW = Math.min(
      maxW,
      Math.max(MIN_WIDTH, resize.originW + (event.clientX - resize.startX)),
    );
    const nextH = Math.min(
      maxH,
      Math.max(MIN_HEIGHT, resize.originH + (event.clientY - resize.startY)),
    );
    setRect((curr) => ({ ...curr, width: nextW, height: nextH }));
  };

  const handleResizePointerEnd = (event: PointerEvent<HTMLDivElement>) => {
    if (resizeOriginRef.current?.pointerId === event.pointerId) {
      resizeOriginRef.current = null;
      setIsResizing(false);
    }
  };

  if (typeof document === 'undefined') {
    return null;
  }

  if (!task) {
    // Keep the same portal + AnimatePresence tree so the closing window can
    // morph back into the row it came from (or blur away if the row is gone).
    // Measured once on the open → closed transition, so re-renders during the
    // exit don't retarget it.
    if (lastOpenTaskIdRef.current !== null) {
      exitOriginRef.current = morphOriginFor(lastOpenTaskIdRef.current, rect);
      lastOpenTaskIdRef.current = null;
      enterOriginRef.current = { taskId: null, origin: null };
    }
    return createPortal(
      <AnimatePresence custom={exitOriginRef.current}>{null}</AnimatePresence>,
      document.body,
    );
  }

  if (enterOriginRef.current.taskId !== task.id) {
    const isFreshOpen = lastOpenTaskIdRef.current === null;
    enterOriginRef.current = {
      taskId: task.id,
      origin: isFreshOpen ? morphOriginFor(task.id, rect) : null,
    };
  }
  lastOpenTaskIdRef.current = task.id;

  const statusMeta = getTaskStatusPresentation(task.status, locale);
  const priorityMeta = task.priority ? getPriorityPresentation(task.priority, locale) : null;

  const handleAddSubtaskSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const clean = subtaskDraft.trim();
    if (!clean) {
      return;
    }
    onAddSubtask(task.id, clean);
    setSubtaskDraft('');
  };

  const handleSaveTag = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onUpdateTask(task.id, { tag: tagDraft.trim() || null });
    setTagPopoverOpen(false);
  };

  const modalNode = (
    <motion.dialog
      key="task-inspector"
      open
      aria-label={copy.dialogLabel}
      data-testid="task-detail-modal"
      data-dragging={isDragging ? 'true' : undefined}
      data-resizing={isResizing ? 'true' : undefined}
      className="cedar-task-inspector"
      custom={enterOriginRef.current.origin}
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
        <RadialReveal key={task.id} delay={0.06} origin="center" />

        {/* Nested 32px hero card: draggable top bar + title + interactive hole/filled TaskChips + description */}
        <div className="cedar-task-inspector__hero-card">
          <header
            className="cedar-task-inspector__header"
            aria-label={copy.dragLabel}
            onPointerDown={handleDragPointerDown}
          >
            <AnimatePresence mode="popLayout" initial={false}>
              {confirmAction !== null ? (
                <motion.div
                  key={confirmAction}
                  layoutId={confirmMorphId(confirmAction)}
                  className="cedar-task-inspector__confirm"
                  data-testid={`task-confirm-${confirmAction}`}
                  data-confirm-action={confirmAction}
                  style={{ borderRadius: 18 }}
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ layout: MORPH_SPRING, opacity: { duration: 0.16 } }}
                >
                  <div className="cedar-task-inspector__confirm-copy">
                    <strong className="cedar-task-inspector__confirm-title">
                      {confirmAction === 'archive' ? copy.archiveTitle : copy.deleteTitle}
                    </strong>
                    <span className="cedar-task-inspector__confirm-sub">
                      {confirmAction === 'archive' ? copy.archiveSubtitle : copy.deleteSubtitle}
                    </span>
                  </div>
                  <div className="cedar-task-inspector__confirm-actions">
                    <Button variant="ghost" size="sm" pill onClick={() => setConfirmAction(null)}>
                      {copy.cancel}
                    </Button>
                    <Button
                      variant={confirmAction === 'delete' ? 'danger' : 'primary'}
                      size="sm"
                      pill
                      onClick={() => {
                        if (confirmAction === 'archive') {
                          onArchiveTask(task.id);
                        } else {
                          onDeleteTask(task.id);
                        }
                        setConfirmAction(null);
                        onClose();
                      }}
                    >
                      {confirmAction === 'archive' ? copy.archiveConfirm : copy.deleteConfirm}
                    </Button>
                  </div>
                </motion.div>
              ) : (
                <motion.div
                  key="bar"
                  className="cedar-task-inspector__bar"
                  initial={{ opacity: 0, filter: 'blur(4px)' }}
                  animate={{ opacity: 1, filter: 'blur(0px)' }}
                  exit={{ opacity: 0, filter: 'blur(4px)' }}
                  transition={{ duration: 0.16 }}
                >
                  <div className="cedar-task-inspector__bar-start">
                    <button
                      type="button"
                      aria-label={copy.closeLabel}
                      title={copy.closeLabel}
                      className="cedar-task-inspector__icon-btn cedar-pressable"
                      onClick={onClose}
                    >
                      <X size={15} strokeWidth={1.65} aria-hidden="true" />
                    </button>
                    <span className="cedar-task-inspector__grip" aria-hidden="true">
                      <GripHorizontal size={15} strokeWidth={1.6} />
                    </span>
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
                      type="button"
                      aria-label={copy.archiveLabel}
                      title={copy.archiveLabel}
                      className="cedar-task-inspector__icon-btn cedar-pressable"
                      onClick={() => setConfirmAction('archive')}
                    >
                      <MorphGhost layoutId={confirmMorphId('archive')} radius={18} />
                      <Archive size={15} strokeWidth={1.55} aria-hidden="true" />
                    </button>

                    <button
                      type="button"
                      aria-label={copy.deleteLabel}
                      title={copy.deleteLabel}
                      className="cedar-task-inspector__icon-btn cedar-task-inspector__icon-btn--danger cedar-pressable"
                      onClick={() => setConfirmAction('delete')}
                    >
                      <MorphGhost layoutId={confirmMorphId('delete')} radius={18} />
                      <Trash2 size={15} strokeWidth={1.55} aria-hidden="true" />
                    </button>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </header>

          <input
            type="text"
            aria-label={copy.titlePlaceholder}
            placeholder={copy.titlePlaceholder}
            value={titleDraft}
            onChange={(event) => {
              const val = event.currentTarget.value;
              setTitleDraft(val);
              if (val.trim().length > 0) {
                onUpdateTask(task.id, { title: val });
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
                      selected={task.status === statusOption}
                      icon={
                        task.status === statusOption ? (
                          <Check size={14} strokeWidth={1.75} />
                        ) : undefined
                      }
                      onSelect={() => onUpdateTask(task.id, { status: statusOption })}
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
                    selected={task.priority === prioVal}
                    icon={
                      task.priority === prioVal ? <Check size={14} strokeWidth={1.75} /> : undefined
                    }
                    onSelect={() => onUpdateTask(task.id, { priority: prioVal })}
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
                  data-selected={task.tag ? 'true' : undefined}
                  data-hole={!task.tag ? 'true' : undefined}
                  className="cedar-picker-trigger cedar-pressable"
                >
                  {task.tag ? (
                    <Tag size={13} strokeWidth={1.5} aria-hidden="true" />
                  ) : (
                    <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
                  )}
                  <span>{task.tag || copy.tagFallback}</span>
                </button>
              </PopoverTrigger>
              <PopoverContent align="start" width="sm" compact>
                <form className="cedar-task-inspector__tag-form" onSubmit={handleSaveTag}>
                  <Input
                    size="sm"
                    autoComplete="off"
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
              value={task.dueLabel ?? ''}
              onChange={(nextLabel) => onUpdateTask(task.id, { dueLabel: nextLabel || null })}
              locale={locale}
              leadingIcon={
                task.dueLabel ? undefined : <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
              }
            />

            {/* Interactive Dual-Ring SVG Analog Clock Time Picker */}
            <TimePickerPopover
              value={task.dueTime ?? ''}
              onChange={(nextTime) => onUpdateTask(task.id, { dueTime: nextTime || null })}
              locale={locale}
              leadingIcon={
                task.dueTime ? undefined : <Plus size={12} strokeWidth={1.7} aria-hidden="true" />
              }
            />
          </div>

          <textarea
            rows={2}
            aria-label={copy.descPlaceholder}
            placeholder={copy.descPlaceholder}
            value={descDraft}
            onChange={(event) => {
              const val = event.currentTarget.value;
              setDescDraft(val);
              onUpdateTask(task.id, { description: val.trim() || null });
            }}
            className="cedar-task-inspector__desc-input"
          />
        </div>

        {/* Subtasks box */}
        {showSubtasks ? (
          <section className="cedar-task-inspector__subtasks" aria-label={copy.subtasksToggle}>
            {task.subtasks.length === 0 ? (
              <div className="cedar-task-inspector__subtasks-empty">
                <ListChecks size={15} strokeWidth={1.5} aria-hidden="true" />
                <span>{copy.noSubtasks}</span>
              </div>
            ) : (
              <ul className="cedar-task-inspector__subtasks-list">
                {task.subtasks.map((sub) => (
                  <li key={sub.id} className="cedar-task-inspector__subtask-row">
                    <Checkbox
                      checked={sub.completed}
                      strikethroughOnChecked
                      onCheckedChange={() => onToggleSubtask(task.id, sub.id)}
                      label={sub.title}
                    />
                  </li>
                ))}
              </ul>
            )}

            <form className="cedar-task-inspector__add-subtask" onSubmit={handleAddSubtaskSubmit}>
              <input
                type="text"
                autoComplete="off"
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
        ) : null}

        {/* Embedded Mini TipTap Rich-Text Note */}
        <div className="cedar-task-inspector__editor">
          <div className="cedar-task-inspector__editor-toolbar">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="cedar-note-toolbar__format-trigger cedar-pressable"
                >
                  <span>{copy.blockLabels[miniToolbarState.block]}</span>
                  <ChevronDown size={13} strokeWidth={1.5} aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuItem
                  icon={<Type size={14} strokeWidth={1.5} />}
                  onSelect={() => miniEditor?.chain().focus().setParagraph().run()}
                >
                  {copy.blockLabels.paragraph}
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<Heading1 size={14} strokeWidth={1.5} />}
                  onSelect={() => miniEditor?.chain().focus().setHeading({ level: 1 }).run()}
                >
                  {copy.blockLabels.h1}
                </DropdownMenuItem>
                <DropdownMenuItem
                  icon={<Heading2 size={14} strokeWidth={1.5} />}
                  onSelect={() => miniEditor?.chain().focus().setHeading({ level: 2 }).run()}
                >
                  {copy.blockLabels.h2}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <div className="cedar-task-inspector__editor-icons">
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.bold}
                aria-pressed={miniToolbarState.bold}
                aria-label={copy.bold}
                icon={<Bold size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleBold().run()}
              />
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.italic}
                aria-pressed={miniToolbarState.italic}
                aria-label={copy.italic}
                icon={<Italic size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleItalic().run()}
              />
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.underline}
                aria-pressed={miniToolbarState.underline}
                aria-label={copy.underline}
                icon={<UnderlineIcon size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleUnderline().run()}
              />
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.strike}
                aria-pressed={miniToolbarState.strike}
                aria-label={copy.strike}
                icon={<Strikethrough size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleStrike().run()}
              />
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.bulletList}
                aria-pressed={miniToolbarState.bulletList}
                aria-label={copy.bulletList}
                icon={<List size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleBulletList().run()}
              />
              <IconButton
                variant="ghost"
                size="sm"
                active={miniToolbarState.orderedList}
                aria-pressed={miniToolbarState.orderedList}
                aria-label={copy.orderedList}
                icon={<ListOrdered size={14} strokeWidth={1.75} />}
                onMouseDown={keepFocus}
                onClick={() => miniEditor?.chain().focus().toggleOrderedList().run()}
              />
            </div>
          </div>

          <div className="cedar-task-inspector__editor-canvas">
            <EditorContent editor={miniEditor} />
          </div>
        </div>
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
    </motion.dialog>
  );

  return createPortal(
    <AnimatePresence custom={exitOriginRef.current}>{modalNode}</AnimatePresence>,
    document.body,
  );
}
