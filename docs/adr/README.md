# Architecture Decision Records (ADRs) — Cedar

Este directorio registra las decisiones arquitectónicas clave de `cedar-workspace`. Cada ADR sigue un formato estructurado (Contexto, Decisión, Diseño Técnico, Alternativas Evaluadas y Consecuencias) para mantener trazabilidad técnica a lo largo de las fases del producto.

## Índice de ADRs

| ID | Título | Estado | Fase principal |
| :--- | :--- | :--- | :--- |
| [ADR-001](./ADR-001-monorepo-y-roadmap-clientes.md) | Monorepo TypeScript, desacoplamiento de branding y entrega de clientes por fases | Aceptado | Fases 1–3 |
| [ADR-002](./ADR-002-backend-100-cloudflare.md) | Arquitectura de Backend 100% sobre la plataforma Cloudflare | Aceptado | Fase 1 |
| [ADR-003](./ADR-003-autenticacion-y-motor-de-cuotas.md) | Autenticación con BetterAuth y motor de cuotas server-side | Aceptado | Fase 1 |
| [ADR-004](./ADR-004-offline-server-authoritative-y-sync.md) | Estrategia Offline-Capable Server-Authoritative y sincronización en vivo | Aceptado | Fases 1–3 |
| [ADR-005](./ADR-005-pipeline-ia-voz-y-privacidad-zdr.md) | Pipeline asíncrono multimodal (voz, imágenes, PDFs) vía Cloudflare AI Gateway + OpenRouter ZDR | Aceptado | Fase 1 |
| [ADR-006](./ADR-006-calendario-bidireccional-y-adaptadores.md) | Integración de calendarios con patrón adaptador y Google Calendar bidireccional | Aceptado | Fases 1–2 |
| [ADR-007](./ADR-007-notificaciones-pwa-push-y-en-mente.md) | Motor de notificaciones de 3 niveles, recordatorios "En mente", Web Push y Email | Aceptado | Fase 1 |
| [ADR-008](./ADR-008-busqueda-hibrida-fts5-vectorize.md) | Organización sin carpetas y búsqueda híbrida (D1 FTS5 + Vectorize + RRF) | Aceptado | Fase 1 |

## Convención de Estados

- **Propuesto:** En discusión técnica.
- **Aceptado:** Decisión vigente que guía la implementación.
- **Reemplazado:** Sustituido por un ADR posterior (se conserva el historial con enlace al sucesor).
- **Deprecado:** Ya no aplica por cambio de alcance del producto.
