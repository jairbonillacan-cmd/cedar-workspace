import type { SupportedLocale } from '@cedar/i18n';
import { cn } from '@cedar/ui';
import { AlignLeft, ListTodo, ListTree, Wand2 } from 'lucide-react';
import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import './AiSelectionBar.css';
import type { SelectionQuickActionType } from './aiLocalExtractor';

export interface SelectionAnchorRect {
  readonly top: number;
  readonly left: number;
  readonly width?: number;
  readonly height?: number;
}

export interface AiSelectionBarProps {
  readonly selectedText: string;
  readonly anchorRect?: SelectionAnchorRect | null;
  readonly visible?: boolean;
  readonly locale?: SupportedLocale;
  readonly pendingAction?: SelectionQuickActionType | null;
  readonly includeClarify?: boolean;
  readonly statusAnnouncement?: string | null;
  readonly onSelectAction: (action: SelectionQuickActionType, selectedText: string) => void;
  readonly onDismiss?: () => void;
  readonly className?: string;
}

interface ActionDescriptor {
  readonly id: SelectionQuickActionType;
  readonly label: string;
  readonly icon: ReactNode;
}

const VIEWPORT_PADDING_PX = 12;
const BAR_ESTIMATED_HEIGHT_PX = 44;
const COMPACT_VIEWPORT_BREAKPOINT_PX = 768;
const MOBILE_DOCK_BOTTOM_EXPR =
  'max(5.5rem, calc(env(safe-area-inset-bottom, 0px) + 5rem), calc(var(--cedar-kb-inset, 0px) + max(0.75rem, env(safe-area-inset-bottom, 0px))))';

function readViewportWidth(): number {
  return typeof window !== 'undefined' ? window.innerWidth : 1280;
}

export function AiSelectionBar({
  selectedText,
  anchorRect = null,
  visible = true,
  locale = 'es',
  pendingAction = null,
  includeClarify = false,
  statusAnnouncement = null,
  onSelectAction,
  onDismiss,
  className,
}: AiSelectionBarProps): ReactNode {
  const toolbarRef = useRef<HTMLDivElement | null>(null);
  const [viewportWidth, setViewportWidth] = useState<number>(readViewportWidth);
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const trimmedText = selectedText.trim();
  const isShown = visible && trimmedText.length > 0;
  const isBusy = pendingAction !== null;
  const isCompactViewport =
    viewportWidth < COMPACT_VIEWPORT_BREAKPOINT_PX ||
    (typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(max-width: 47.99rem)').matches);

  const copy = useMemo(
    () =>
      locale === 'en'
        ? {
            toolbarLabel: 'Selection actions',
            makeTask: 'Create task',
            extractSubtasks: 'Split subtasks',
            summarize: 'Summarize',
            clarify: 'Clarify',
          }
        : {
            toolbarLabel: 'Acciones para la selección',
            makeTask: 'Crear tarea',
            extractSubtasks: 'Dividir en subtareas',
            summarize: 'Resumir',
            clarify: 'Clarificar',
          },
    [locale],
  );

  const actions = useMemo<readonly ActionDescriptor[]>(() => {
    const base: ActionDescriptor[] = [
      {
        id: 'make_task',
        label: copy.makeTask,
        icon: <ListTodo size={14} strokeWidth={1.5} aria-hidden="true" />,
      },
      {
        id: 'extract_subtasks',
        label: copy.extractSubtasks,
        icon: <ListTree size={14} strokeWidth={1.5} aria-hidden="true" />,
      },
      {
        id: 'summarize',
        label: copy.summarize,
        icon: <AlignLeft size={14} strokeWidth={1.5} aria-hidden="true" />,
      },
    ];
    if (includeClarify) {
      base.push({
        id: 'clarify',
        label: copy.clarify,
        icon: <Wand2 size={14} strokeWidth={1.5} aria-hidden="true" />,
      });
    }
    return base;
  }, [copy.clarify, copy.extractSubtasks, copy.makeTask, copy.summarize, includeClarify]);

  // Roving tabindex keyboard fallback when native `focusgroup` is unsupported
  useEffect(() => {
    if (!isShown) {
      return;
    }
    const bar = toolbarRef.current;
    if (!bar) {
      return;
    }

    const supportsFocusgroup =
      typeof HTMLElement !== 'undefined' && 'focusGroup' in HTMLElement.prototype;

    const getButtons = (): HTMLButtonElement[] =>
      Array.from(bar.querySelectorAll<HTMLButtonElement>('button[data-selection-action]'));

    if (!supportsFocusgroup) {
      const items = getButtons();
      items.forEach((button, idx) => {
        button.tabIndex = idx === 0 ? 0 : -1;
      });
    }

    const handleFocusIn = (event: FocusEvent) => {
      if (supportsFocusgroup) {
        return;
      }
      const items = getButtons();
      const target = event.target;
      if (target instanceof HTMLButtonElement && items.includes(target)) {
        for (const button of items) {
          button.tabIndex = button === target ? 0 : -1;
        }
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onDismiss?.();
        return;
      }

      if (supportsFocusgroup) {
        return;
      }

      const items = getButtons();
      if (items.length === 0) {
        return;
      }
      const target = event.target;
      if (!(target instanceof HTMLButtonElement)) {
        return;
      }
      const currentIdx = items.indexOf(target);
      if (currentIdx === -1) {
        return;
      }

      const rtl =
        typeof getComputedStyle === 'function' && getComputedStyle(bar).direction === 'rtl';
      let nextIdx: number | null = null;

      if (event.key === 'ArrowRight') {
        nextIdx = (currentIdx + (rtl ? -1 : 1) + items.length) % items.length;
      } else if (event.key === 'ArrowLeft') {
        nextIdx = (currentIdx + (rtl ? 1 : -1) + items.length) % items.length;
      } else if (event.key === 'Home') {
        nextIdx = 0;
      } else if (event.key === 'End') {
        nextIdx = items.length - 1;
      }

      if (nextIdx !== null) {
        event.preventDefault();
        items[nextIdx]?.focus();
      }
    };

    bar.addEventListener('focusin', handleFocusIn);
    bar.addEventListener('keydown', handleKeyDown);
    return () => {
      bar.removeEventListener('focusin', handleFocusIn);
      bar.removeEventListener('keydown', handleKeyDown);
    };
  }, [isShown, onDismiss]);

  useEffect(() => {
    if (!isShown || typeof window === 'undefined') {
      return undefined;
    }
    setViewportWidth(window.innerWidth);
    const handleResize = () => {
      setViewportWidth(window.innerWidth);
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [isShown]);

  const layoutMeasureKey = `${actions.length}:${locale}:${viewportWidth}`;
  useLayoutEffect(() => {
    if (!isShown || layoutMeasureKey.length === 0) {
      return;
    }
    const el = toolbarRef.current;
    if (!el) {
      return;
    }
    const width = el.offsetWidth;
    if (width > 0) {
      setMeasuredWidth((prev) => (prev === width ? prev : width));
    }
  }, [isShown, layoutMeasureKey]);

  const floatingStyle = useMemo<CSSProperties | undefined>(() => {
    if (!anchorRect) {
      return undefined;
    }

    if (isCompactViewport) {
      return {
        position: 'fixed',
        left: '50%',
        bottom: MOBILE_DOCK_BOTTOM_EXPR,
        transform: 'translateX(-50%)',
        maxWidth: `calc(100vw - ${VIEWPORT_PADDING_PX * 2}px)`,
      };
    }

    const fallbackWidth = Math.min(320, Math.max(120, viewportWidth - VIEWPORT_PADDING_PX * 2));
    const effectiveWidth =
      measuredWidth !== null && measuredWidth > 0 ? measuredWidth : fallbackWidth;
    const halfWidth = effectiveWidth / 2;
    const minX = VIEWPORT_PADDING_PX + halfWidth;
    const maxX = Math.max(minX, viewportWidth - VIEWPORT_PADDING_PX - halfWidth);
    const anchorCenterX = anchorRect.left + (anchorRect.width ?? 0) / 2;
    const clampedX = Math.max(minX, Math.min(maxX, anchorCenterX));

    const placeBelow = anchorRect.top < BAR_ESTIMATED_HEIGHT_PX + VIEWPORT_PADDING_PX * 2;
    const topPx = placeBelow
      ? anchorRect.top + (anchorRect.height ?? 24) + 10
      : Math.max(VIEWPORT_PADDING_PX, anchorRect.top - BAR_ESTIMATED_HEIGHT_PX - 10);

    return {
      position: 'fixed',
      left: `${Math.round(clampedX)}px`,
      top: `${Math.round(topPx)}px`,
      transform: 'translateX(-50%)',
      maxWidth: `calc(100vw - ${VIEWPORT_PADDING_PX * 2}px)`,
    };
  }, [anchorRect, isCompactViewport, measuredWidth, viewportWidth]);

  const preserveEditorSelection = useCallback((event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
  }, []);

  const handleActionClick = useCallback(
    (actionId: SelectionQuickActionType) => {
      if (isBusy) {
        return;
      }
      onSelectAction(actionId, trimmedText);
    },
    [isBusy, onSelectAction, trimmedText],
  );

  if (!isShown) {
    return null;
  }

  const focusgroupAttrs: Record<string, string> = {
    focusgroup: 'toolbar wrap',
  };

  return (
    <div
      className={cn(
        'cedar-ai-selection-bar__anchor',
        anchorRect && 'cedar-ai-selection-bar__anchor--floating',
      )}
      data-docked={isCompactViewport && anchorRect ? 'bottom' : undefined}
      style={floatingStyle}
    >
      <div
        ref={toolbarRef}
        role="toolbar"
        aria-label={copy.toolbarLabel}
        data-testid="ai-selection-bar"
        data-state="open"
        data-origin="bottom-center"
        data-docked={isCompactViewport && anchorRect ? 'bottom' : undefined}
        style={
          isCompactViewport
            ? { flexWrap: 'wrap', justifyContent: 'center', maxWidth: '100%' }
            : undefined
        }
        className={cn('cedar-ai-selection-bar cedar-popover-pop', className)}
        {...focusgroupAttrs}
      >
        {actions.map((action, index) => {
          const isPending = pendingAction === action.id;
          return (
            <span key={action.id} className="cedar-ai-selection-bar__slot">
              {index > 0 ? (
                <hr aria-orientation="vertical" className="cedar-ai-selection-bar__sep" />
              ) : null}
              <button
                type="button"
                data-selection-action={action.id}
                data-pending={isPending ? 'true' : undefined}
                aria-disabled={isBusy ? 'true' : undefined}
                className="cedar-ai-selection-bar__btn cedar-pressable"
                onMouseDown={preserveEditorSelection}
                onClick={() => handleActionClick(action.id)}
              >
                {action.icon}
                <span>{action.label}</span>
              </button>
            </span>
          );
        })}
      </div>

      <output className="sr-only" aria-live="polite" aria-atomic="true">
        {statusAnnouncement ?? ''}
      </output>
    </div>
  );
}
