---
name: cedar-design-system
description: Enforces the Cedar Design System, atomic component rules, monochrome-plus-multi-palette tokens, squircle geometry, DM Sans/Geist Mono typography, blur-reveal/spring-morph motion standards, and Storybook conventions across apps/web and packages/ui. Read before creating or modifying any UI component, page, or animation in this repository.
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
3. **Verify brand decoupling:** Never hardcode commercial brand names, external reference app names, production domains, personal emails, or private prompts in tracked files. Use codename **Cedar** internally and read visible branding from env config (`VITE_APP_NAME`, etc.).

## Hard Visual & Token Guardrails

- **Colors:** Use semantic CSS variables only (`--bg-canvas`, `--bg-surface`, `--bg-surface-low`, `--bg-surface-subtle`, `--bg-surface-high`, `--bg-surface-hover`, `--bg-surface-highest`, `--bg-glass-inverted`, `--text-on-glass-inverted`, `--text-primary`, `--text-secondary`, `--text-muted`, `--border-subtle`, `--border-strong`, `--border-control`, `--action-primary`, `--on-action-primary`, `--accent`, `--accent-hover`, `--accent-soft`, `--on-accent`, `--ambient-a`, `--ambient-b`, `--status-*`). Never hardcode raw hex values in components.
- **Themes & 8 Curated Palettes:** Every component must work cleanly in **both** Light Soft Matte (`#fbf9fc` canvas / `#ffffff` surface / `#f5f3f6` low surface) and Pure OLED Dark (`#000000` canvas / `#101012` surface / `#19191d` high surface), across all 8 `[data-palette]` palettes (`oled` default, `cedar`, `graphite`, `crimson`, `emerald`, `cobalt`, `violet`, `rose`).
- **Tonal separation over heavy boxes:** Prefer borderless tonal steps (`--bg-surface-low` on `--bg-canvas`) and subtle shadows (`--shadow-soft`, `--shadow-modal`, `--shadow-pill`) rather than heavy borders everywhere.
- **No AI Slop:** Never add neon glows, gradient text, loud rainbow gradients, colored drop shadows, emoji icons, exclamation marks in UI copy, or uppercase wide-tracked labels. Keep ambient color restricted to `.cedar-ambient-card` (`--ambient-a`/`--ambient-b` over `--bg-surface-low`) and frosted dark menus to `.cedar-glass-inverted`.
- **Typography:** `DM Sans` (`400`, `500`, rare `600`) + `Geist Mono` (`tabular-nums` for times, dates, credits, shortcuts). Use `rem` exclusively for font sizes. Always use sentence case.
- **Spacing & Squircle Geometry:** Strict `4px` (`0.25rem`) grid. Use generous squircle radii (`--radius-modal: 2rem`, `--radius-surface: 1.75rem`, `--radius-card: 1.25rem`, `--radius-input: 1rem`, `--radius-control: 0.875rem`, `--radius-pill: 9999px`) and apply nested radius math (`inner = max(4px, outer - padding)`).
- **Icons:** `lucide-react` only, `16px` or `18px`, `strokeWidth={1.5}`, inheriting text color.

## Motion Guardrails

- **Frequency rule:** Keyboard shortcuts and 100+/day actions (`Cmd/Ctrl+K`, quick compose `N`, list navigation) animate at **0ms** (`.cedar-no-motion`).
- **Explicit properties only:** Never write `transition: all`. Animate `transform`, `opacity`, `filter`, `border-radius`, or explicit colors.
- **Never `scale(0)`:** Enter surfaces from `0.93`–`0.985` + `opacity: 0` with subtle blur (`--blur-pop: 6px` / `--blur-spring: 8px` / `--blur-flow: 12px`).
- **Signature primitives:** Use `.cedar-flow-in` (blur-reveal with `--stagger-index` × `45ms`), `.cedar-spring-pop`, `.cedar-morph-pill` (circle ↔ squircle spring morph via `--ease-spring`), `.cedar-pressable` (`scaleX(0.96) scaleY(0.94)` squash + `--ease-spring-soft` release), and blur+spring `.cedar-modal-pop` / `.cedar-popover-pop`.
- **Layering & hover hygiene:** Wrap component CSS in `@layer components`, scope `:hover` inside `@media (hover: hover) and (pointer: fine)`, and respect `@media (prefers-reduced-motion: reduce)` (removing blur, scale, stagger, and ambient drift cleanly) plus `@media (forced-colors: active)`.

## Accessibility & Storybook Checklist

- Maintain WCAG AA ≥ 4.5:1 text contrast and WCAG 1.4.11 ≥ 3:1 non-text control contrast across all surface tiers and all 8 palettes.
- Never remove focus rings without a visible `:focus-visible` replacement (`var(--focus-ring)`).
- Never set `user-scalable=no` in viewport metadata; maintain `44px` minimum touch targets on coarse pointers.
- Every new atom or molecule in `packages/ui` requires a Storybook story verified in Light, OLED Dark, multiple palettes via the toolbar switcher, Interactive/Error/Disabled states, and zero `@storybook/addon-a11y` violations.
