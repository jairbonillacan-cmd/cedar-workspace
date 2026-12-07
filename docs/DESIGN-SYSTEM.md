# Design System — Cedar (`packages/ui`)

| Campo | Valor |
| :--- | :--- |
| **Versión** | 2.0 |
| **Fecha** | 2026-12-06 |
| **Paquete objetivo** | `packages/ui` (React + TypeScript + Tailwind CSS v4 + Base UI/Radix + Motion) |
| **Catálogo vivo** | Storybook (`@storybook/react-vite`) con `@storybook/addon-a11y`, selector de **Tema** y selector de **Paleta** |
| **Temas soportados (v2.0)** | **Claro (Mate Suave)** y **Oscuro (OLED Puro)** × **8 paletas curadas** (`[data-palette]`) |

---

## 1. Dirección Creativa (Norte Visual)

- **Producto:** Espacio personal de captura rápida (texto, voz, imágenes y PDFs) que convierte pensamientos sueltos en tareas, eventos de calendario y recordatorios suaves con un clic.
- **Carácter:** Aireado, minimalista, táctil y preciso (*airy, tactile, squircle-rounded minimalist*).
- **Mundo material:** Superficies monocromas en mate suave con escalones tonales sin cajas duras (tema claro), o instrumentos nocturnos sobre negro OLED puro `#000000` (tema oscuro), complementados con superficies escarchadas invertidas (`.cedar-glass-inverted`) para menús de contexto flotantes y una malla ambiental muy sutil (`.cedar-ambient-card`) teñida por la paleta elegida.
- **Momentos de riqueza visual:**
  1. El morph táctil de círculo a squircle en iconos de navegación activos y orbes de paleta (`.cedar-morph-pill`).
  2. La cápsula de grabación/reproducción de voz y las tarjetas propuestas por la IA revelándose con blur-reveal escalonado (`.cedar-flow-in`).
  3. La vista de agenda donde los bloques de tiempo y la línea de hora actual respiran sin ruido visual.
- **Detalle firma (*Signature*):** Superficies neutras ultra-limpias con una de **8 paletas curadas** (`oled` por defecto) que tiñe con disciplina el acento (`--accent`), el resaltado de frase origen (`source_quote` con `--accent-soft`) y la malla ambiental suave (`--ambient-a` / `--ambient-b`).

> **Principio rector:** El *chrome* (navegación, paneles base, botones neutros) permanece silencioso y libre de bordes pesados. El contenido del usuario —sus notas, tareas y tiempo— es siempre el protagonista.

---

## 2. Tokens Semánticos de Color y Multi-Paleta

Todos los colores se exponen como **CSS Custom Properties** en `@layer theme` dentro de `packages/ui/src/styles/tokens.css`, soportando `:root` (sistema), `[data-theme="light"]`, `[data-theme="dark"]` y `[data-palette="..."]` en `<html>` (con resolución progresiva `light-dark()` y fallbacks completos + Forced Colors Mode). Se prohíben colores hexadecimales sueltos dentro de componentes.

### Superficies Claro (Mate Suave) y Oscuro (OLED Puro)

| Token semántico | Claro (`light`) | Oscuro (`dark` / OLED) | Uso |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#fbf9fc` | `#000000` | Fondo base del viewport |
| `--bg-surface` | `#ffffff` | `#101012` | Modales elevados, tarjetas flotantes, inputs limpios |
| `--bg-surface-low` | `#f5f3f6` | `#101012` | Lienzo de nota, círculos de navegación, columnas kanban, ajustes (sin bordes duros) |
| `--bg-surface-subtle` | `#f2f0f4` | `#141417` | Paneles secundarios y fondos atenuados |
| `--bg-surface-high` | `#eceaef` | `#19191d` | Chips píldora, círculos en dark, rellenos hover |
| `--bg-surface-hover` | `#eceaef` | `#1e1e23` | Estado hover de filas, menús y botones neutros |
| `--bg-surface-highest` | `#e4e2e5` | `#28282d` | Controles secundarios presionados o elevados |
| `--bg-glass-inverted` | `rgba(54, 54, 58, 0.84)` | `rgba(28, 28, 32, 0.88)` | Popovers y menús flotantes escarchados oscuros |
| `--text-on-glass-inverted` | `#ffffff` | `#ffffff` | Texto e iconos sobre vidrio escarchado invertido |
| `--border-glass-inverted` | `rgba(255, 255, 255, 0.14)` | `rgba(255, 255, 255, 0.14)` | Filete sutil de superficies escarchadas |
| `--text-primary` | `#1b1b1e` | `#eceaef` | Títulos, cuerpo de notas, tareas activas |
| `--text-secondary` | `#585a63` | `#a2a4ad` | Subtítulos, descripciones, fechas, etiquetas |
| `--text-muted` | `#686a73` | `#8a8c96` | Placeholders y metadatos (WCAG AA ≥ 4.5:1 en todos los niveles de superficie) |
| `--border-subtle` | `rgba(27, 27, 30, 0.08)` | `rgba(255, 255, 255, 0.09)` | Divisores finos y separadores suaves |
| `--border-strong` | `rgba(27, 27, 30, 0.14)` | `rgba(255, 255, 255, 0.16)` | Bordes en hover y énfasis estructural |
| `--border-control` | `#84868f` | `#74767f` | Contornos de controles e inputs (WCAG 1.4.11 ≥ 3:1 en todas las superficies) |
| `--action-primary` | `#000000` | `#ffffff` | Botón primario (monocromo de máximo contraste) |
| `--action-primary-hover` | `#222226` | `#e4e2e5` | Estado hover de acción primaria |
| `--on-action-primary` | `#ffffff` | `#000000` | Texto e icono sobre botón primario |
| `--status-success` | `#1b7844` | `#4ade80` | Confirmaciones, sincronizado, completado |
| `--status-warning` | `#9a5b06` | `#facc15` | Cuota cercana al límite, choque de horario |
| `--status-danger` | `#b91c1c` | `#f87171` | Errores de validación, borrado destructivo |

### Elevación ambiental (Sombras)

| Token | Claro (`light`) | Oscuro (`dark` / OLED) | Uso |
| :--- | :--- | :--- | :--- |
| `--shadow-soft` | `0 2px 12px rgba(0, 0, 0, 0.05), 0 0 0 1px rgba(27, 27, 30, 0.06)` | `0 0 0 1px var(--border-subtle)` | Tarjetas elevadas, indicador de tab activo |
| `--shadow-floating` | `0 6px 24px rgba(0, 0, 0, 0.08), 0 1px 3px rgba(0, 0, 0, 0.04)` | `0 8px 28px rgba(0, 0, 0, 0.56), 0 0 0 1px var(--border-subtle)` | Popovers, dropdowns y controles flotantes |
| `--shadow-modal` | `0 24px 64px rgba(0, 0, 0, 0.14), 0 4px 16px rgba(0, 0, 0, 0.06)` | `0 24px 64px rgba(0, 0, 0, 0.72), 0 0 0 1px var(--border-strong)` | Modales, sheets y `.cedar-glass-inverted` |
| `--shadow-pill` | `0 6px 24px rgba(0, 0, 0, 0.08)` | `0 8px 24px rgba(0, 0, 0, 0.52), 0 0 0 1px var(--border-subtle)` | Dock móvil flotante y cápsulas |

### 8 Paletas Curadas (`[data-palette="..."]`, por defecto `oled`)

Cada paleta mantiene las superficies neutras completamente limpias y monocromas, y define 6 tokens sincronizados en Claro y OLED Oscuro: `--accent`, `--accent-hover`, `--accent-soft`, `--on-accent`, `--ambient-a` y `--ambient-b`.

| Paleta (`data-palette`) | Carácter | `--accent` (Claro) | `--accent` (OLED) | `--on-accent` (Claro / OLED) |
| :--- | :--- | :--- | :--- | :--- |
| `oled` *(defecto)* | Monocromo + terciario violeta sutil | `#8b3fc7` | `#b46df0` | `#ffffff` / `#000000` |
| `cedar` | Terracota cálida | `#b85324` | `#e07a47` | `#ffffff` / `#000000` |
| `graphite` | Pizarra fría | `#4f5563` | `#9ba3b4` | `#ffffff` / `#000000` |
| `crimson` | Rojo coral cálido | `#d13639` | `#f26b6e` | `#ffffff` / `#000000` |
| `emerald` | Verde botánico | `#1b8045` | `#43c77a` | `#ffffff` / `#000000` |
| `cobalt` | Azul estudio | `#2563eb` | `#609bff` | `#ffffff` / `#000000` |
| `violet` | Amatista profunda | `#7c3aed` | `#a77bff` | `#ffffff` / `#000000` |
| `rose` | Rosa estudio suave | `#bd3f7e` | `#ee7db5` | `#ffffff` / `#000000` |

### Reglas estrictas de color y profundidad
- **Sin AI slop:** Se prohíben texto degradado, brillos neón, sombras de colores saturados, iconos emoji o adornos chillones. La malla ambiental suave (`.cedar-ambient-card`) es únicamente un velo radial contenido sobre `--bg-surface-low` usando `--ambient-a` y `--ambient-b`.
- **Paneles aireados sin cajas rígidas:** Priorizar separación por escalón tonal (`--bg-canvas` → `--bg-surface-low` → `--bg-surface`) antes que acumular bordes sólidos.
- **Profundidad en tema oscuro:** Escalones limpios (`#000000` → `#101012` → `#141417` → `#19191d` → `#28282d`) con filetes finos `--border-subtle` / `--border-strong`.
- **Contraste y Forced Colors:** WCAG AA ≥ 4.5:1 en todo texto y botones `--accent` (`--on-accent`), ≥ 3:1 en controles (`--border-control`) y mapeo completo a colores del sistema en `@media (forced-colors: active)`.

---

## 3. Tipografía (Escala en `rem`)

Toda la escala tipográfica utiliza `rem` (nunca `px` fijos) para respetar las preferencias de accesibilidad y zoom del usuario.

| Rol | Familia | Uso |
| :--- | :--- | :--- |
| `--font-sans` | `"DM Sans", system-ui, -apple-system, sans-serif` | Interfaz completa, notas, tareas y navegación |
| `--font-mono` | `"Geist Mono", ui-monospace, SFMono-Regular, monospace` | Horas, fechas tabulares, atajos (`Kbd`), métricas de créditos/uso |

### Escala y pesos
- **Pesos permitidos:** `400` (regular) y `500` (medium) para el 95% de la interfaz; `600` solo para énfasis puntual. **Prohibido usar `700`–`900` en encabezados de la app.**
- **Jerarquía por tamaño y tono**, no por negritas pesadas.
- **Capitalización:** *Sentence case* en toda la interfaz (`Tareas de hoy`, `Créditos del mes`), nunca etiquetas en MAYÚSCULAS con espaciado abierto.
- **Números:** `font-variant-numeric: tabular-nums` obligatorio en horas, temporizadores de voz, fechas y contadores de créditos.
- **Tracking:** Nunca usar *letter-spacing* negativo en texto pequeño (`≤ 1rem`); reservar `-0.02em` únicamente para titulares grandes (`≥ 1.5rem`).

| Token | Tamaño | Altura de línea | Peso | Uso |
| :--- | :--- | :--- | :--- | :--- |
| `--text-xs` | `0.75rem` (12px) | `1.125rem` | 400 / 500 | Chips, metadatos, atajos `Kbd`, timestamps |
| `--text-sm` | `0.8125rem` (13px) | `1.25rem` | 400 / 500 | Controles compactos, subtareas, navegación |
| `--text-base` | `0.9375rem` (15px) | `1.5rem` | 400 / 500 | Cuerpo del editor de notas, títulos de tareas, párrafos |
| `--text-lg` | `1.125rem` (18px) | `1.5rem` | 500 | Títulos de modal y secciones |
| `--text-xl` | `1.375rem` (22px) | `1.75rem` | 500 | Encabezado de vista principal |
| `--text-display` | `2.25rem` (36px) | `2.5rem` | 500 | Titulares de landing / estados hero |

---

## 4. Espaciado, Geometría Squircle e Iconografía

### Grilla de espaciado (base `4px` / `0.25rem`)
- Todo `padding`, `margin` y `gap` debe ser múltiplo de `4px` (`4, 8, 12, 16, 20, 24, 32, 40, 48`). Se permite un paso de `2px` solo para micro-ajustes dentro de controles compactos.
- **Densidad consistente:**
  - Objetivos táctiles mínimos: `44px` (`--tap-target-min: 2.75rem`) en punteros táctiles.
  - Tarjetas y paneles de nota: padding `16px`–`24px`.
  - Márgenes exteriores de página: `24px` en escritorio, `16px` en móvil.

### Geometría Squircle Generosa y Radios Anidados
Cuando un elemento redondeado vive dentro de otro contenedor redondeado:

$$\text{radio}_{\text{interno}} = \max(4\text{px},\ \text{radio}_{\text{externo}} - \text{padding})$$

| Token semántico | Valor | Uso |
| :--- | :--- | :--- |
| `--radius-modal` | `2rem` (`32px`) | Modales y hojas flotantes amplias |
| `--radius-surface` | `1.75rem` (`28px`) | Lienzo de nota, popovers, `.cedar-glass-inverted`, `.cedar-ambient-card` |
| `--radius-card` | `1.25rem` (`20px`) | Tarjetas de tareas, propuestas IA, columnas kanban, menús |
| `--radius-input` | `1rem` (`16px`) | Campos de texto, inputs flotantes y orbes de paleta activos |
| `--radius-control` | `0.875rem` (`14px`) | Botones táctiles e iconos de navegación en estado activo |
| `--radius-pill` | `9999px` | Chips, switches, tabs segmentadas, dock móvil y avatares |

Se conservan los tokens base `--radius-xs` (`4px`), `--radius-sm` (`8px`), `--radius-md` (`10px`), `--radius-lg` (`16px`), `--radius-xl` (`20px`), `--radius-full` (`9999px`), `--radius-outer` y `--radius-inner` para compatibilidad completa.

### Iconografía
- **Set único:** **Lucide Icons** (`lucide-react`).
- **Tamaño y trazo consistentes:** `16px` (controles/chips/listas) o `18px` (navegación/toolbar), siempre con `strokeWidth={1.5}`.
- **Color:** Heredan `--text-secondary` o `--text-muted` (cambian a `--text-primary` o `--on-action-primary` en estado activo). **Prohibido usar emojis como iconos de interfaz.**

---

## 5. Lenguaje de Movimiento (Blur-Reveal y Spring-Morph)

Basado en ingeniería de diseño táctil (*Emil Kowalski* + *transitions.dev* + *Modern Web Guidance*): **cada animación comunica continuidad espacial, respuesta física o confirmación de estado sin ralentizar flujos frecuentes**.

### Matriz de decisión por frecuencia
| Frecuencia de uso | Regla | Ejemplos en Cedar |
| :--- | :--- | :--- |
| **100+ veces/día** (atajos de teclado) | **Sin animación (`0ms` / `.cedar-no-motion`)** | Abrir `Cmd/Ctrl+K`, foco al compositor con `N`, navegar lista con flechas |
| **Decenas de veces/día** | **Táctil inmediata (`120–160ms`)** | Hover en filas, squash `:active` (`scaleX(0.96) scaleY(0.94)`), resaltar `source_quote`, salidas rápidas |
| **Ocasional** | **Spring calibrado (`280–300ms`)** | Morph de icono de navegación o orbe (`.cedar-morph-pill`), pop blur+spring de modales y popovers, checkbox stroke-draw |
| **Poco frecuente** | **Blur-reveal fluido (`380ms` + `45ms` stagger)** | Entrada escalonada de vistas, tarjetas de propuestas IA (`.cedar-flow-in`), cambio de estado de grabación |

### Tokens de movimiento (`packages/ui/src/styles/motion.css`)
```css
:root {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);         /* Salidas rápidas y feedback */
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);     /* Movimientos simétricos */
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);      /* Drawers y sheets móviles */
  --ease-spring: cubic-bezier(0.38, 0.49, 0, 1.38);   /* Morph círculo ↔ squircle */
  --ease-spring-soft: cubic-bezier(0.34, 1.28, 0.64, 1); /* Spring pop y retorno táctil */
  --ease-flow: cubic-bezier(0.25, 0.1, 0.25, 1);      /* Blur-reveal suave */

  --dur-none: 0ms;
  --dur-micro: 120ms;
  --dur-fast: 160ms;
  --dur-base: 220ms;
  --dur-slow: 300ms;
  --dur-spring: 300ms;
  --dur-flow: 380ms;
}
```

### Primitivas CSS oficiales (`@layer components`)
- `.cedar-flow-in`: entrada blur-reveal desde `opacity: 0; filter: blur(12px); transform: translateY(12px) scale(0.985)` hasta reposo en `380ms var(--ease-flow) both`, con `animation-delay: calc(var(--stagger-index, 0) * 45ms)`.
- `.cedar-spring-pop`: entrada desde `opacity: 0; filter: blur(8px); transform: scale(0.93)` hasta `scale(1)` en `300ms var(--ease-spring-soft) both`.
- `.cedar-morph-pill`: transición explícita de `border-radius` y `transform` (`280ms var(--ease-spring)`) junto con `background-color` y `color` (`140ms var(--ease-out)`), impulsando el morph de círculo `50%` a squircle `14px` (navegación) o `16px` (orbes de paleta).
- `.cedar-pressable`: compresión táctil `transform: scaleX(0.96) scaleY(0.94)` en `:active` (`120ms var(--ease-out)`) con retorno elástico (`300ms var(--ease-spring-soft)`).
- `.cedar-modal-pop` y `.cedar-popover-pop`: apertura blur+spring desde `filter: blur(6px)` y `scale(0.95)` (nunca `scale(0)`), y cierre limpio con `--ease-out` sin rebote.
- `.cedar-glass-inverted`: superficie oscura translúcida escarchada (`backdrop-filter: blur(22px) saturate(1.4)` con fallback opaco).
- `.cedar-ambient-card`: malla radial suave de `--ambient-a` y `--ambient-b` sobre `--bg-surface-low` con deriva lenta por `transform` (desactivada bajo `prefers-reduced-motion: reduce` y `forced-colors: active`).

### Reglas técnicas obligatorias de animación
1. **Nunca usar `transition: all`.** Declarar propiedades explícitas (`transform`, `opacity`, `filter`, `border-radius`, `background-color`, `border-color`, `color`).
2. **Nunca escalar desde `scale(0)`.** Toda superficie entra desde `0.93`–`0.985` + `opacity: 0`.
3. **Origen espacial:** Los dropdowns y popovers escalan desde su disparador (`transform-origin` anclado); los modales escalan centrados.
4. **División de herramientas:**
   - **CSS puro:** `.cedar-flow-in`, `.cedar-spring-pop`, `.cedar-morph-pill`, `.cedar-pressable`, `.cedar-popover-pop`, `.cedar-modal-pop`, `.cedar-check-draw`, `.cedar-shake`, `.cedar-shimmer`, `.cedar-shimmer-text`.
   - **Motion (`motion/react`):** Transiciones FLIP compartidas (`layoutId` para píldora activa en `SegmentedTabs` y apertura de detalle) y gestos de arrastre táctil.
5. **Accesibilidad obligatoria:** `@media (prefers-reduced-motion: reduce)` elimina desenfoques, escalas, rebotes, deriva ambiental y retrasos de stagger, conservando únicamente fundidos breves de opacidad (`120ms`) o transiciones de color.

---

## 6. Arquitectura de Layout y Responsive

### Escritorio (`≥ 768px`)
- **Riel lateral limpio:** Barra izquierda compacta con iconos circulares en `--bg-surface-low` que se transforman en squircles de `14px` (`.cedar-morph-pill`) al activarse: **Notas**, **Tareas**, **Calendario** y **Búsqueda (`Cmd+K`)** + acceso inferior a **Bandeja de avisos**, **Uso/Créditos** y **Ajustes**.
- **Vista Notas (pantalla principal *Notes-first*):**
  - Distribución partida adaptable: **Editor de nota rápida** en superficie mate sin bordes duros (`--bg-surface-low`, `--radius-surface`) + **Panel contextual derecho** con **Propuestas IA** y **Tareas/Eventos vinculados** (hover ilumina `source_quote` con `--accent-soft`).
- **Vista Tareas:** Conmutador **Lista ↔ Tablero** con columnas suaves en `--bg-surface-low` y filtros píldora.
- **Vista Calendario:** Vistas **Día / Semana / Agenda** con eventos internos + Google Calendar y línea de hora actual en `--accent`.

### Móvil PWA (`< 768px`)
- Contenido a **1 columna** optimizado para el pulgar.
- **Dock inferior flotante** (`border-radius: var(--radius-pill)`, `box-shadow: var(--shadow-pill)`, `env(safe-area-inset-bottom)`) con 4 iconos + botón circular dedicado de **Captura rápida (texto/voz)**.
- **Zoom habilitado:** Prohibido `user-scalable=no` en el `<meta name="viewport">`.

---

## 7. Inventario de Componentes Atómicos (`packages/ui` + Storybook)

Cada componente en `packages/ui/src/` incluye su historia `*.stories.tsx` verificable desde la barra superior de Storybook en **Claro / Oscuro OLED**, en cualquiera de las **8 paletas**, en **Móvil (390px)** y con cero alertas en **`@storybook/addon-a11y`**:

### Átomos (`packages/ui/src/atoms/`)
- `Button` (variantes: `primary`, `secondary`, `ghost`, `accent`, `danger`; tamaños: `sm`, `md`, `lg`; `pill` opcional y squash táctil).
- `IconButton` (siempre con `aria-label` obligatorio; soporte `squircle` / `circle` con morph activo).
- `Badge` / `Chip` (píldoras suaves en `--bg-surface-high` y tonos semánticos atenuados).
- `Input` / `Textarea` (radio `--radius-input`, variante `floating` opcional y `.cedar-shake` en error).
- `Checkbox` (squircle con `.cedar-check-draw`).
- `Toggle` (interruptor píldora táctil para *Planear con IA* y ajustes).
- `Kbd` (teclas de atajo en `Geist Mono`, ej. `Ctrl` `K`).
- `Skeleton` y `ThinkingStatus` (indicador silencioso con `.cedar-shimmer` y `.cedar-shimmer-text`).

### Moléculas (`packages/ui/src/molecules/`)
- `SegmentedTabs` (pista píldora con indicador deslizante `layoutId` horizontal o vertical).
- `DropdownMenu` y `Popover` (primitivos accesibles con variante opcional `glass-inverted` y apertura blur+spring).
- `ModalDialog` y `BottomSheet` (modal `--radius-modal` centrado en escritorio, sheet arrastrable en móvil).
- `ToastStack` (notificaciones apiladas con acción *Deshacer* y regiones `aria-live`).
- `VoiceCapsule` (grabación con temporizador `tabular-nums` hasta `05:00`, onda minimalista y reproductor integrado).
- `AttachmentCard` (vista previa de imagen o PDF adjunto con estado de subida/análisis).
- `CreditMeter` (barra discreta de créditos disponibles y enlace al desglose de actividad).

---

## 8. Reglas de Copy y Guardrails Anti-Slop

- **Sin signos de exclamación (`!`)** en textos de interfaz.
- **Sin palabras vacías o hype:** prohibido usar *"mágico"*, *"potenciado por IA"*, *"revoluciona"*, *"increíble"* o badges tipo `Nuevo ✨`.
- **Etiquetas breves y concretas:** `Buscar` (no `Busca cualquier cosa...`), `Hoy` (no `¡Bienvenido de nuevo!`).
- **Sin punto final** en títulos, botones, etiquetas o captions cortos; solo párrafos de varias oraciones llevan punto final.
- **Estados vacíos útiles:** Explican en una línea tranquila qué aparece ahí y ofrecen una única acción directa.
- **Foco visible obligatorio:** Todo elemento interactivo conserva un anillo `:focus-visible` limpio (`var(--focus-ring)` con `var(--focus-ring-offset)`).
