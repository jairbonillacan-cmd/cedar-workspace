/**
 * Floating windows (task inspector, create docks, AI panel) close on Escape
 * through a window-level listener. When the key comes from a menu or popover
 * stacked above them (Radix portals those to <body>), that layer owns the
 * Escape: it should dismiss only itself, not the window underneath.
 */
const LAYER_ABOVE_SELECTOR =
  '[data-radix-popper-content-wrapper], [role="menu"], .cedar-morph-layer';

export function isEscapeOwnedByLayerAbove(event: KeyboardEvent): boolean {
  if (event.defaultPrevented) {
    return true;
  }
  const target = event.target;
  return target instanceof Element && target.closest(LAYER_ABOVE_SELECTOR) !== null;
}
