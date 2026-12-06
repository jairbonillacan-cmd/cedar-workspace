# ADR-001: Monorepo TypeScript, desacoplamiento de branding y entrega de clientes por fases

- **Estado:** Aceptado
- **Fecha:** 2026-12-06
- **Contexto del equipo:** Solo developer asistido por agentes de IA, entorno principal de desarrollo en Windows.

## Contexto

Cedar requiere presencia a mediano plazo en **Web**, **Windows**, **macOS**, **iOS** y **Android**, ofreciendo una experiencia rápida, animaciones fluidas (60–120 fps), grabación de voz confiable y arquitectura preparada para i18n.

Construir cinco interfaces independientes en lenguajes nativos distintos (Swift + Kotlin + GUI en Rust + TypeScript) multiplicaría el esfuerzo de implementación, pruebas, CI/CD y mantenimiento entre 3x y 4x, volviendo inviable iterar rápido en solitario (especialmente al desarrollar desde Windows sin Xcode local). Al mismo tiempo, se busca:
1. Llegar cuanto antes a un **MVP funcional 100% Web / PWA** (Fase 1).
2. Aprovechar **Rust nativo** en escritorio Windows en la Fase 2 para arranque rápido, bajo consumo de memoria, atajos globales y almacenamiento SQLite local sin reescribir la UI.
3. Reutilizar contratos, validaciones, lógica de dominio, i18n y cliente API al sumar móvil (iOS/Android) y macOS en la Fase 3.
4. Mantener la marca comercial desacoplada del código público del repositorio.

## Decisión

Adoptar un **Monorepo TypeScript gestionado con `pnpm` workspaces y Turborepo**, con entrega de clientes en **3 fases secuenciales**:

1. **Fase 1 (MVP v1.0) — Web App / PWA (`apps/web`):**
   - **React + Vite + TypeScript + Tailwind CSS** + animaciones aceleradas por GPU (CSS moderno / Motion).
   - **PWA instalable** (Service Worker con Workbox/Vite PWA + Web Manifest generado dinámicamente por entorno) optimizada tanto para escritorio como para móvil.
2. **Fase 2 (v1.1) — Escritorio Windows (`apps/desktop`):**
   - **Tauri v2 (core nativo en Rust)** envolviendo exactamente el build de `apps/web` sobre WebView2 nativo de Windows.
   - Permite atajos globales del sistema (ej. captura rápida desde cualquier ventana), *system tray*, notificaciones nativas del SO y SQLite local en Rust sin el peso en RAM/binario de Electron.
3. **Fase 3 (v1.2) — Móvil (`apps/mobile`) y macOS (`apps/desktop`):**
   - **React Native con Expo (Nueva Arquitectura + Reanimated)** compilado desde la nube vía Expo EAS Build para iOS y Android, consumiendo los mismos paquetes compartidos del monorepo.
   - Compilación de `apps/desktop` (Tauri v2) para macOS vía runners de CI.

### Estructura objetivo del Monorepo

```text
cedar-workspace/
├── apps/
│   ├── api/            # Backend Cloudflare Workers (Hono, Queues, DO, Cron)
│   ├── web/            # Fase 1: Web App / PWA (React + Vite + Tailwind)
│   ├── desktop/        # Fase 2/3: Shell nativo Tauri v2 (Rust) envolviendo apps/web
│   └── mobile/         # Fase 3: App iOS/Android (React Native + Expo)
├── packages/
│   ├── domain/         # Entidades, Zod schemas, reglas puras de fechas/estados
│   ├── api-client/     # Cliente HTTP tipado (Hono RPC / OpenAPI)
│   ├── sync-core/      # Lógica de Outbox, delta sync y resolución LWW (agnóstico de storage)
│   ├── i18n/           # Diccionarios (es por defecto, en listo para habilitar)
│   └── config/         # Presets de TypeScript, ESLint/Biome y Tailwind
└── docs/               # PRD y ADRs
```

### Desacoplamiento de Branding por Entorno (White-label Config)
- Ningún paquete rastreado en Git codifica nombres comerciales públicos, dominios productivos ni assets de marca final.
- `apps/web` y `apps/api` leen `VITE_APP_NAME`, `VITE_APP_SHORT_NAME`, `VITE_APP_DOMAIN`, `VITE_SUPPORT_EMAIL` y tokens de tema desde variables de entorno en tiempo de build/despliegue.
- El `manifest.webmanifest` y las etiquetas `<title>` / OpenGraph se generan a partir de dichas variables durante el pipeline de compilación.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Nativo por plataforma (Swift + Kotlin + Rust GUI + Web)** | 4–5 UIs separadas, 3x–4x costo de mantenimiento y bloqueo de compilación local de Swift/Xcode en Windows. |
| **Flutter para las 5 plataformas** | Experiencia Web (PWA ligera, carga inicial, ergonomía de edición de texto en navegador) inferior a React/Vite para una Fase 1 100% Web. |
| **Electron para escritorio** | Binarios pesados (~120–200 MB) y alto consumo base de RAM frente a Tauri v2 (~5–15 MB con core en Rust). |
| **Lanzar las 5 plataformas en paralelo en MVP** | Retrasa la validación del flujo de IA meses enteros antes de obtener feedback real de usuarios. |

## Consecuencias

### Positivas
- **Máxima velocidad en solitario + IA:** Un lenguaje dominante (TypeScript) con tipos compartidos *end-to-end* entre backend Cloudflare y todos los clientes.
- **Rendimiento nativo donde importa:** Tauri v2 ofrece velocidad y ligereza de Rust en Windows/macOS; Expo Nueva Arquitectura ofrece animaciones a 60–120 fps en móvil.
- **Cero desperdicio entre fases:** La Web App de Fase 1 se convierte directamente en la UI de escritorio de Fase 2.

### Trade-offs y Mitigaciones
- **Tauri en macOS usa WKWebView y Windows usa WebView2:** Posibles diferencias menores de CSS/audio entre motores. *Mitigación:* usar APIs web estándar + abstracción de captura de audio y storage detrás de interfaces en `packages/sync-core` (intercambiando implementaciones Web vs. Tauri/Rust vs. Expo).
- **Expo mantiene una capa de UI separada de `apps/web`:** En Fase 3 se construyen pantallas móviles específicas para ergonomía táctil, pero el 100% de la lógica, estado de sincronización y contratos API se reutilizan.
