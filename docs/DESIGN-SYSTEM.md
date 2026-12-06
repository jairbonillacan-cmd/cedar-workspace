# Design System — Cedar (`packages/ui`)

| Campo | Valor |
| :--- | :--- |
| **Versión** | 1.0 |
| **Fecha** | 2026-12-06 |
| **Paquete objetivo** | `packages/ui` (React + TypeScript + Tailwind CSS v4 + Base UI/Radix + Motion) |
| **Catálogo vivo** | Storybook (`@storybook/react-vite`) con `@storybook/addon-a11y` |
| **Temas soportados (v1.0)** | **Claro (Papel Mate)** y **Oscuro (OLED Puro)** |

---

## 1. Dirección Creativa (Norte Visual)

- **Producto:** Espacio personal de captura rápida (texto, voz, imágenes y PDFs) que convierte pensamientos sueltos en tareas, eventos de calendario y recordatorios suaves con un clic.
- **Carácter:** Sereno, preciso y táctil (*calm, exact, tactile*).
- **Mundo material:** Papel mate y tinta sobre un escritorio ordenado con luz natural (tema claro), o instrumentos de lectura nocturna sobre superficie OLED mate (tema oscuro).
- **Momentos de riqueza visual:**
  1. La cápsula de grabación/reproducción de voz y las tarjetas propuestas por la IA expandiéndose bajo la nota.
  2. La vista de agenda donde los bloques de tiempo y el estado de disponibilidad respiran sin ruido visual.
- **Detalle firma (*Signature*):** El **hilo de tinta cedro (`--accent`)** — un solo acento cálido usado con disciplina para iluminar la frase origen (`source_quote`) dentro de la nota al pasar sobre una tarea vinculada, marcar la hora actual en el calendario y señalar la grabación activa.

> **Principio rector:** El *chrome* (navegación, bordes, botones neutros, fondos) siempre permanece silencioso. El contenido del usuario —sus notas, tareas y tiempo— es el protagonista.

---

## 2. Tokens Semánticos de Color

Todos los colores se exponen como **CSS Custom Properties** en `:root` y `[data-theme="dark"]` (respetando `prefers-color-scheme` por defecto y permitiendo cambio manual). Se prohíben colores hexadecimales sueltos dentro de componentes.

### Paleta Claro (Papel Mate) y Oscuro (OLED Puro)

| Token semántico | Claro (`light`) | Oscuro (`dark` / OLED) | Uso |
| :--- | :--- | :--- | :--- |
| `--bg-canvas` | `#faf9f7` | `#000000` | Fondo base del viewport |
| `--bg-surface` | `#ffffff` | `#0e0e10` | Panel principal (editor, tarjetas elevadas, modales) |
| `--bg-surface-subtle` | `#f3f1ee` | `#161619` | Paneles secundarios, columnas, inputs, chips inactivos |
| `--bg-surface-hover` | `#ebe8e3` | `#1f1f24` | Estado hover de filas, ítems de menú y botones neutros |
| `--text-primary` | `#171615` | `#f2f1ef` | Títulos, cuerpo de notas, tareas activas |
| `--text-secondary` | `#5c5853` | `#a19e99` | Subtítulos, descripciones, fechas, etiquetas |
| `--text-muted` | `#8a857e` | `#6e6b66` | Placeholders, metadatos, contadores silenciosos |
| `--border-subtle` | `color-mix(in srgb, #171615 7%, transparent)` | `color-mix(in srgb, #f2f1ef 8%, transparent)` | Divisores, bordes de tarjetas y campos |
| `--border-strong` | `color-mix(in srgb, #171615 15%, transparent)` | `color-mix(in srgb, #f2f1ef 16%, transparent)` | Bordes en hover, botones secundarios, focus |
| `--action-primary` | `#171615` | `#f2f1ef` | Botón primario (monocromo intencional) |
| `--on-action-primary` | `#faf9f7` | `#09090b` | Texto/icono sobre botón primario |
| `--accent` | `#b85324` | `#e07a47` | Detalle firma (cita origen, grabación activa, bloque actual) |
| `--accent-soft` | `color-mix(in srgb, #b85324 12%, transparent)` | `color-mix(in srgb, #e07a47 16%, transparent)` | Fondo de resaltado `source_quote` y selecciones sutiles |
| `--status-success` | `#237a4b` | `#4ade80` | Confirmaciones, sincronizado, completado |
| `--status-warning` | `#a16207` | `#facc15` | Cuota cercana al límite, choque de horario |
| `--status-danger` | `#b91c1c` | `#f87171` | Errores de validación, borrado destructivo |

### Reglas estrictas de color y profundidad
- **Sin degradados de color en superficies ni texto degradado.** Tampoco se permiten *glows* neón, sombras de colores ni manchas radiales detrás del contenido.
- **Profundidad en tema oscuro:** Exclusivamente por escalones de superficie (`#000000` → `#0e0e10` → `#161619` → `#1f1f24`) y líneas finas (`--border-subtle`), sin sombras difusas pesadas.
- **Profundidad en tema claro:** Sombras neutras pequeñas y suaves únicamente en superficies flotantes (popovers, modales, dock móvil).
- **Contraste mínimo:** WCAG AA ≥ 4.5:1 en todo texto y ≥ 3:1 en controles interactivos.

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

## 4. Espaciado, Radios Anidados e Iconografía

### Grilla de espaciado (base `4px` / `0.25rem`)
- Todo `padding`, `margin` y `gap` debe ser múltiplo de `4px` (`4, 8, 12, 16, 20, 24, 32, 40, 48`). Se permite un paso de `2px` solo para micro-ajustes dentro de controles compactos.
- **Densidad consistente:**
  - Ítems de navegación: altura `36px` (`2.25rem`), gap `4px`.
  - Tarjetas y bloques internos: padding `16px`–`20px`.
  - Márgenes exteriores de página: `24px` en escritorio, `16px` en móvil.

### Regla de radios anidados (*Nested Radius*)
Cuando un elemento redondeado vive dentro de otro contenedor redondeado:

$$\text{radio}_{\text{interno}} = \max(4\text{px},\ \text{radio}_{\text{externo}} - \text{padding})$$

| Elemento | Token | Valor |
| :--- | :--- | :--- |
| Controles pequeños, checkboxes, keycaps | `--radius-sm` | `6px` – `8px` |
| Botones, inputs, filas seleccionables | `--radius-md` | `10px` – `12px` |
| Tarjetas de tareas, propuestas IA, popovers | `--radius-lg` | `16px` |
| Panel del editor, modales, sheets | `--radius-xl` | `20px` – `24px` |
| Chips de estado, avatares, dock móvil, tabs pill | `--radius-full` | `9999px` |

### Iconografía
- **Set único:** **Lucide Icons** (`lucide-react`).
- **Tamaño y trazo consistentes:** `16px` (controles/chips/listas) o `18px` (navegación/toolbar), siempre con `strokeWidth={1.5}`.
- **Color:** Heredan `--text-secondary` o `--text-muted` (cambian a `--text-primary` en estado activo). **Prohibido usar emojis como iconos de interfaz.**

---

## 5. Lenguaje de Movimiento y Animaciones

Basado en ingeniería de diseño táctil (*Emil Kowalski* + *transitions.dev* + *Modern Web Guidance*): **cada animación debe tener un propósito claro (continuidad espacial, confirmación de estado o guía visual)**.

### Matriz de decisión por frecuencia
| Frecuencia de uso | Regla | Ejemplos en Cedar |
| :--- | :--- | :--- |
| **100+ veces/día** (atajos de teclado) | **Sin animación (0 ms)** | Abrir `Cmd/Ctrl+K`, foco al compositor con `N`, navegar lista con flechas |
| **Decenas de veces/día** | **Ultra-rápida (≤ 150 ms)** | Hover en filas, `:active` en botones (`scale(0.97)`), resaltar `source_quote` |
| **Ocasional** | **Calibrada (180–280 ms)** | Abrir/cerrar modales, desplegar propuestas IA, tabs deslizantes, toasts, checkboxes |
| **Poco frecuente** | **Con carácter (280–360 ms)** | Morph de detalle de tarea, reordenar lista, cambio de estado de grabación |

### Tokens de movimiento (CSS)
```css
:root {
  --ease-out: cubic-bezier(0.23, 1, 0.32, 1);        /* Entradas, salidas y feedback */
  --ease-in-out: cubic-bezier(0.77, 0, 0.175, 1);    /* Movimiento en pantalla / tabs */
  --ease-drawer: cubic-bezier(0.32, 0.72, 0, 1);     /* Drawers y sheets móviles */
  --dur-instant: 120ms;
  --dur-fast: 160ms;
  --dur-base: 220ms;
  --dur-slow: 300ms;
}
```

### Reglas técnicas obligatorias de animación
1. **Nunca usar `transition: all`.** Declarar propiedades explícitas (`transform`, `opacity`, `background-color`, `border-color`, `color`, `filter`).
2. **Nunca escalar desde `scale(0)`.** Las entradas usan `scale(0.96)` + `opacity: 0` (opcionalmente un `blur(4px)` sutil en paneles/tarjetas IA).
3. **Presión táctil en botones:** Todo botón interactivo responde con `transform: scale(0.97)` en `:active` (`120ms var(--ease-out)`).
4. **Origen espacial:** Los dropdowns y popovers escalan desde su disparador (`transform-origin` anclado); los modales escalan centrados.
5. **División de herramientas:**
   - **CSS puro (`transitions.dev`):** `tabs-sliding`, `checkbox-check`, `toggle`, `menu-dropdown`, `modal`, `panel-reveal`, `thinking-states`, `toast`, `banner-stacking`, `error-state-shake`, `skeleton-reveal`, `icon-swap`.
   - **Motion (`motion/react`):** Transiciones FLIP compartidas (`layoutId` para píldora activa y apertura de tarjeta → detalle) y gestos de arrastre en tareas/kanban.
6. **Accesibilidad obligatoria:** Todo bloque animado incluye `@media (prefers-reduced-motion: reduce)` reduciendo desplazamientos/desenfoques a fundidos simples o 0 ms.

---

## 6. Arquitectura de Layout y Responsive

### Escritorio (`≥ 768px`)
- **Riel lateral limpio:** Barra izquierda compacta (`64px` iconos con tooltip o `220px` expandible con botón discreto) con 4 destinos principales: **Notas**, **Tareas**, **Calendario** y **Búsqueda (`Cmd+K`)** + acceso inferior a **Bandeja de avisos**, **Uso/Créditos** y **Ajustes**.
- **Vista Notas (pantalla principal *Notes-first*):**
  - Distribución partida adaptable: **Editor de nota rápida** a la izquierda (libre, sin bordes pesados, barra superior mínima con micrófono, adjuntar imagen/PDF, toggle IA y punto sutil de guardado) + **Panel contextual derecho** con **Propuestas IA** (tarjetas en estado `proposed` con *Aceptar todo*) y **Tareas/Eventos vinculados** a esa nota (hover ilumina `source_quote` en el texto).
- **Vista Tareas:** Conmutador **Lista ↔ Tablero** con filtros limpios (*Hoy*, *Próximas*, *En mente*, *Completadas*).
- **Vista Calendario:** Vistas **Día / Semana / Agenda** con eventos internos + Google Calendar y línea de hora actual en `--accent`.

### Móvil PWA (`< 768px`)
- Contenido a **1 columna** optimizado para el pulgar.
- **Dock inferior flotante** (`position: sticky/fixed`, `border-radius: 9999px`, `env(safe-area-inset-bottom)`) con 4 iconos + botón circular dedicado de **Captura rápida (texto/voz)**.
- **Zoom habilitado:** Prohibido `user-scalable=no` en el `<meta name="viewport">`.

---

## 7. Inventario de Componentes Atómicos (`packages/ui` + Storybook)

Cada componente listado aquí vive en `packages/ui/src/` con su historia correspondiente `*.stories.tsx` verificada en **Claro**, **Oscuro OLED**, **Móvil (390px)** y **`@storybook/addon-a11y`**:

### Átomos (`packages/ui/src/atoms/`)
- `Button` (variantes: `primary`, `secondary`, `ghost`, `danger`; tamaños: `sm`, `md`, `lg`; con estado `loading` y `:active scale(0.97)`).
- `IconButton` (siempre con `aria-label` obligatorio y `Tooltip` opcional).
- `Badge` / `Chip` (etiquetas, fecha, prioridad, estado de sincronización; tonos neutros y semánticos atenuados).
- `Input` / `Textarea` (etiqueta clara, mensaje de error accesible con `error-state-shake` en fallo).
- `Checkbox` (animación stroke-draw de `transitions.dev`).
- `Toggle` (interruptor táctil para *Planear con IA* y ajustes).
- `Kbd` (teclas de atajo en `Geist Mono`, ej. `Ctrl` `K`).
- `Skeleton` y `ThinkingStatus` (indicador silencioso de procesamiento IA con `shimmer-text` sin brillos exagerados).

### Moléculas (`packages/ui/src/molecules/`)
- `SegmentedTabs` (control segmentado con píldora deslizante).
- `DropdownMenu` y `Popover` (primitivos accesibles Base UI/Radix con origen anclado).
- `ModalDialog` y `BottomSheet` (modal centrado en escritorio, sheet arrastrable en móvil).
- `ToastStack` (notificaciones apiladas con acción rápida *Deshacer* y regiones `aria-live`).
- `VoiceCapsule` (grabación con temporizador `tabular-nums` hasta `05:00`, onda minimalista y reproductor integrado).
- `AttachmentCard` (vista previa de imagen o PDF adjunto con estado de subida/análisis).
- `CreditMeter` (barra discreta de créditos disponibles y enlace al desglose de actividad).

### Organismos (`packages/ui/src/organisms/` — compuestos sobre átomos/moléculas)
- `NoteEditorShell` (editor de texto, toolbar mínima, adjuntos, toggle IA y resaltado de `source_quote`).
- `AiProposalTray` (bandeja de tarjetas propuestas con *Aceptar todo*, editar individual y descartar).
- `TaskRow` y `TaskDetailModal` (checkbox, chips, subtareas anidadas con línea guía, hover vinculado a `source_quote`).
- `AiActivityModal` (transparencia de ejecuciones recientes: reconciliación incremental, créditos usados y acciones).
- `AppShell` (riel escritorio + dock móvil + paleta de comandos).

---

## 8. Reglas de Copy y Guardrails Anti-Slop

- **Sin signos de exclamación (`!`)** en textos de interfaz.
- **Sin palabras vacías o hype:** prohibido usar *"mágico"*, *"potenciado por IA"*, *"revoluciona"*, *"increíble"* o badges tipo `Nuevo ✨`.
- **Etiquetas breves y concretas:** `Buscar` (no `Busca cualquier cosa...`), `Hoy` (no `¡Bienvenido de nuevo! 👋`).
- **Sin punto final** en títulos, botones, etiquetas o captions cortos; solo párrafos de varias oraciones llevan punto final.
- **Estados vacíos útiles:** Explican en una línea tranquila qué aparece ahí y ofrecen una única acción directa.
- **Foco visible obligatorio:** Todo elemento interactivo conserva un anillo `:focus-visible` limpio (`2px solid var(--border-strong)` o `var(--accent)` con `outline-offset: 2px`).
