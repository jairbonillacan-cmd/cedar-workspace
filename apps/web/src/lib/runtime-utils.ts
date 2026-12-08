/**
 * Returns true when `value` is a non-null plain/object record (excluding arrays).
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Resolves the user's IANA timezone via `Intl.DateTimeFormat`, falling back safely to `'UTC'`.
 */
export function resolveLocalTimezone(): string {
  try {
    if (typeof Intl !== 'undefined' && typeof Intl.DateTimeFormat === 'function') {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (typeof timeZone === 'string' && timeZone.trim().length > 0) {
        return timeZone.trim().slice(0, 64);
      }
    }
  } catch {
    // Fall back to UTC if environment Intl lacks timezone support.
  }
  return 'UTC';
}

/**
 * Strips combining diacritical marks and normalizes case/whitespace for
 * instant Spanish/English matching (e.g. "reunion" matches "Reunión semanal").
 */
export function normalizeSearchText(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim();
}

/**
 * Returns true when `target` is (or sits inside) an editable form control or textbox
 * so global single-key shortcuts do not hijack typing.
 */
export function isEditableElement(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) {
    return false;
  }
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  if (target.isContentEditable) {
    return true;
  }
  if (target.getAttribute('role') === 'textbox') {
    return true;
  }
  return Boolean(
    target.closest(
      'input, textarea, select, [contenteditable="true"], [contenteditable=""], [role="textbox"]',
    ),
  );
}
