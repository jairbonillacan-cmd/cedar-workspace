/**
 * Floating windows (task inspector, create docks, AI panel) close on Escape
 * through a window-level listener. When the key comes from a menu or popover
 * stacked above them (Radix portals those to <body>), that layer owns the
 * Escape: it should dismiss only itself, not the window underneath.
 */
const LAYER_ABOVE_SELECTOR =
  '[data-radix-popper-content-wrapper], [role="menu"], [role="dialog"], dialog[open], .cedar-morph-layer';

export function isEscapeOwnedByLayerAbove(
  event: KeyboardEvent,
  currentLayer?: Element | null,
): boolean {
  if (event.defaultPrevented || event.isComposing) {
    return true;
  }
  const target = event.target;
  if (!(target instanceof Element)) {
    return false;
  }
  const closestLayer = target.closest(LAYER_ABOVE_SELECTOR);
  if (closestLayer === null) {
    return false;
  }
  if (currentLayer && closestLayer === currentLayer) {
    return false;
  }
  return true;
}
