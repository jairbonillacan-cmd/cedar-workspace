import { type RefObject, useEffect } from 'react';

export const INERT_COUNT_ATTRIBUTE = 'data-cedar-inert-count';

const NON_CONTENT_TAGS = new Set(['SCRIPT', 'STYLE', 'LINK', 'META', 'NOSCRIPT', 'TEMPLATE']);

interface OriginalInertState {
  readonly hadInert: boolean;
  readonly prevAriaHidden: string | null;
}

const originalStates = new WeakMap<HTMLElement, OriginalInertState>();

function parseInertCount(element: HTMLElement): number {
  const raw = element.getAttribute(INERT_COUNT_ATTRIBUTE);
  if (raw === null) {
    return 0;
  }
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function acquireInert(element: HTMLElement): void {
  const previousCount = parseInertCount(element);
  if (previousCount === 0) {
    originalStates.set(element, {
      hadInert: element.hasAttribute('inert') || element.inert === true,
      prevAriaHidden: element.getAttribute('aria-hidden'),
    });
    element.inert = true;
    element.setAttribute('inert', '');
    element.setAttribute('aria-hidden', 'true');
  }
  element.setAttribute(INERT_COUNT_ATTRIBUTE, String(previousCount + 1));
}

function releaseInert(element: HTMLElement): void {
  const currentCount = parseInertCount(element);
  const nextCount = Math.max(0, currentCount - 1);
  if (nextCount > 0) {
    element.setAttribute(INERT_COUNT_ATTRIBUTE, String(nextCount));
    return;
  }

  element.removeAttribute(INERT_COUNT_ATTRIBUTE);
  const saved = originalStates.get(element);
  originalStates.delete(element);

  if (!saved?.hadInert) {
    element.inert = false;
    element.removeAttribute('inert');
  }

  if (saved && saved.prevAriaHidden !== null) {
    element.setAttribute('aria-hidden', saved.prevAriaHidden);
  } else {
    element.removeAttribute('aria-hidden');
  }
}

function collectBackgroundSiblings(containerEl: HTMLElement): HTMLElement[] {
  if (typeof document === 'undefined' || !document.body) {
    return [];
  }

  const targets: HTMLElement[] = [];
  let current: HTMLElement | null = containerEl;

  while (current && current !== document.body) {
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) {
      break;
    }

    for (const child of Array.from(parent.children)) {
      if (
        child === current ||
        !(child instanceof HTMLElement) ||
        NON_CONTENT_TAGS.has(child.tagName) ||
        child.contains(containerEl) ||
        child.hasAttribute('data-radix-popper-content-wrapper') ||
        child.hasAttribute('data-radix-portal')
      ) {
        continue;
      }
      targets.push(child);
    }

    if (parent === document.body) {
      break;
    }
    current = parent;
  }

  return targets;
}

/**
 * Marks `#root` / `document.body` siblings (and ancestor siblings for inline overlays)
 * outside an active modal container as `inert` + `aria-hidden="true"` using a ref-counted
 * `data-cedar-inert-count` attribute so overlapping modals restore cleanly on close/unmount.
 */
export function useInertBackground(
  active: boolean,
  containerRef: RefObject<HTMLElement | null>,
): void {
  useEffect(() => {
    if (!active || typeof document === 'undefined') {
      return undefined;
    }

    const containerEl = containerRef.current;
    if (!containerEl) {
      return undefined;
    }

    const targets = collectBackgroundSiblings(containerEl);
    for (const target of targets) {
      acquireInert(target);
    }

    return () => {
      for (const target of targets) {
        releaseInert(target);
      }
    };
  }, [active, containerRef]);
}
