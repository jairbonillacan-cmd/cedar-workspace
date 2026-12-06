---
name: cedar-design-system
description: Enforces the Cedar Design System, atomic component rules, monochrome-plus-cedar-accent tokens, DM Sans/Geist Mono typography, motion standards, and Storybook conventions across apps/web and packages/ui. Read before creating or modifying any UI component, page, or animation in this repository.
---

# Cedar Design System Skill

Before creating or editing **any** UI component, layout, style, or animation in `cedar-workspace`, follow these mandatory rules and consult `docs/DESIGN-SYSTEM.md`.

## Mandatory Workflow

1. **Reuse before creating:** Check `packages/ui/src/` first. Never create ad-hoc buttons, inputs, modals, chips, tabs, or toggles inside `apps/web`. Add reusable primitives to `packages/ui` with a Storybook story (`*.stories.tsx`).
2. **Consult companion skills when relevant:**
   - Run `modern-web-guidance` first for HTML/CSS/DOM primitives (modals, popovers, forms, dark mode, a11y, CWV).
   - Use `transitions-dev` recipes (`t-*` CSS patterns) for micro-transitions (tabs, checkboxes, toggles, dropdowns, modals, toasts, thinking states, error shakes).
   - Use `emil-design-eng` principles for press states, easing curves, origin-aware popovers, and frequency-based animation decisions.
   - Run `unslop` and `web-design-guidelines` to audit visual polish, spacing rhythm, copy, and accessibility before shipping screens.
3. **Verify brand decoupling:** Never hardcode public brand names, production domains, or private prompts in tracked files. Read visible branding from env config (`VITE_APP_NAME`, etc.).

## Hard Visual & Token Guardrails

- **Colors:** Use semantic CSS variables only (`--bg-canvas`, `--bg-surface`, `--bg-surface-subtle`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-subtle`, `--action-primary`, `--accent`, `--accent-soft`, `--status-*`). Never hardcode raw hex values in components.
- **Themes:** Every component must work cleanly in **both** Light (`#faf9f7` canvas / `#ffffff` surface) and OLED Dark (`#000000` canvas / `#0e0e10` surface).
- **No AI Slop:** Never add purple/rainbow gradients, neon glows, colored drop shadows, emoji icons, exclamation marks in UI copy, or uppercase wide-tracked labels.
- **Typography:** `DM Sans` (`400`, `500`, rare `600`) + `Geist Mono` (`tabular-nums` for times, dates, credits, shortcuts). Use `rem` exclusively for font sizes. Always use sentence case.
- **Spacing & Radii:** Strict `4px` (`0.25rem`) grid. Apply nested radius (`inner = max(4px, outer - padding)`).
- **Icons:** `lucide-react` only, `16px` or `18px`, `strokeWidth={1.5}`, inheriting text color.

## Motion Guardrails

- **Frequency rule:** Keyboard shortcuts and 100+/day actions (`Cmd/Ctrl+K`, quick compose `N`, list navigation) animate at **0ms**.
- **Explicit properties only:** Never write `transition: all`. Animate `transform`, `opacity`, `filter`, or explicit colors.
- **No `scale(0)`:** Enter surfaces from `scale(0.96)` + `opacity: 0`.
- **Press feedback:** Interactive buttons scale to `0.97` on `:active` (`120ms var(--ease-out)`).
- **Reduced motion:** Every animated component must respect `@media (prefers-reduced-motion: reduce)`.

## Accessibility & Storybook Checklist

- Never remove focus rings without a visible `:focus-visible` replacement.
- Never set `user-scalable=no` in viewport metadata.
- Every new atom or molecule in `packages/ui` requires a Storybook story covering Light, OLED Dark, Interactive/Error/Disabled states, and zero `@storybook/addon-a11y` violations.
