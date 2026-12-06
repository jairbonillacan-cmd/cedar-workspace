# ADR-004: Estrategia Offline-Capable Server-Authoritative y sincronización en vivo

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Una aplicación de captura rápida pierde su propósito si falla o se congela cuando el usuario está sin señal (metro, elevador, vuelo) o si tarda segundos en abrir una nota. Sin embargo, al tratarse de un producto pensado para monetizarse:
1. El cliente **nunca** debe poder ejecutar IA, transcripción ni saltarse cuotas localmente.
2. El modelo de sincronización debe funcionar de forma uniforme en **Fase 1 (Web/PWA con IndexedDB)** y escalar limpiamente a **Fase 2 (Tauri con SQLite en Rust)** y **Fase 3 (Expo con SQLite móvil)**.
3. La complejidad técnica debe mantenerse acotada para un desarrollador en solitario (sin el sobrecosto de mantener CRDTs complejos en D1).

## Decisión

Adoptar el patrón **Offline-Capable Server-Authoritative** encapsulado en `packages/sync-core` con adaptadores intercambiables de almacenamiento local:

### 1. Almacenamiento Local por Plataforma
- **Fase 1 (Web/PWA):** **IndexedDB** (vía Dexie o capa fina tipada) para metadatos/texto de notas, tareas, eventos en caché y blobs temporales de audio pendientes en cola *Outbox*.
- **Fase 2 (Tauri Windows/macOS):** **SQLite local** gestionado desde Rust (vía plugin SQL de Tauri).
- **Fase 3 (Expo iOS/Android):** **SQLite local** (`expo-sqlite`) + sistema de archivos nativo para audios en cola.

### 2. Ciclo de Escritura Optimista + Cola Outbox Acotada
1. Al crear o editar una nota/tarea, la UI actualiza inmediatamente el almacenamiento local (< 50 ms) y encola una mutación idempotente (`mutation_id = crypto.randomUUID()`, `entity_id`, `op`, `payload`, `client_updated_at`) en el **Outbox**.
2. Para notas de voz sin conexión, el cliente permite encolar hasta **5 grabaciones pendientes** (límite configurable en `sync-core`) para evitar acumulación indefinida sin validación de sesión.
3. Cuando hay conectividad, el sincronizador vacía el Outbox hacia `POST /v1/sync/push`:
   - El Worker valida sesión activa, pertenencia de entidad y cuotas en D1.
   - Si una mutación dispara IA y el usuario excedió su cuota, el Worker **persiste la nota** (cero pérdida de datos del usuario) pero marca `ai_status = 'quota_blocked'` y devuelve el motivo al cliente.
   - Los audios pendientes se suben primero mediante **URL prefirmada de R2** validada por cuota de almacenamiento/duración, y luego confirman el registro en D1 para encolar transcripción.

### 3. Sincronización Incremental (Delta Sync) y Tiempo Real
- **Pull incremental (`GET /v1/sync/pull?cursor=<server_seq>`):**
  - Toda escritura confirmada en D1 incrementa un contador monotónico `sync_seq` por usuario (almacenado en D1 y coordinado con su Durable Object) y guarda borrados lógicos (`deleted_at`) para propagar eliminaciones a otros dispositivos.
  - Al abrir la app o reconectar, el cliente descarga únicamente los cambios posteriores a su último `cursor`.
- **Actualizaciones en vivo vía Durable Objects (`UserHubDO`):**
  - Cada usuario tiene una instancia determinística: `env.USER_HUB.getByName(userId)`.
  - Los clientes activos mantienen una conexión WebSocket ligera usando la **WebSocket Hibernation API** de Cloudflare (costo mínimo cuando el cliente está inactivo).
  - Cuando finaliza un job asíncrono (ej. transcripción terminada, tarjetas IA listas, cambio desde Google Calendar u otro dispositivo), el Worker notifica al `UserHubDO` vía RPC y este emite un evento compacto (`{ type: 'SYNC_HINT', seq }`) a todas las pestañas/dispositivos conectados.

### 4. Resolución de Conflictos
- **Last-Write-Wins (LWW) a nivel de campo/entidad** basado en timestamp del servidor y número de versión (`version` entero incremental).
- En caso improbable de edición offline simultánea de la **misma nota** en dos dispositivos distintos, si la versión base difiere de la versión actual en D1 y el cuerpo de texto cambió en ambos lados, el servidor aplica la escritura más reciente y guarda una copia de respaldo en el historial de conflicto (`note_conflict_copy`) para que nunca se pierda texto escrito por el usuario.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **CRDT completo (Yjs / Automerge)** | Diseñado para edición colaborativa simultánea entre múltiples personas; añade complejidad elevada de serialización, indexación FTS5 y extracción IA sin aportar beneficio proporcional en una app individual. |
| **100% Online sin caché local** | Experiencia lenta en móvil/redes inestables y pérdida de ideas cuando el usuario no tiene señal. |
| **Local-first puro sin autoridad de servidor** | Dificulta aplicar cuotas mensuales, revocar sesiones y proteger funciones monetizadas de IA y sincronización. |

## Consecuencias

### Positivas
- **Percepción instantánea:** La app abre y permite escribir o grabar en milisegundos, incluso sin internet.
- **Protección total de ingresos:** Ninguna función de pago o costosa (STT, LLM, Calendar sync, Vectorize) puede ejecutarse sin validación en Cloudflare Workers.
- **Un solo motor en `packages/sync-core`:** Escala de Web/PWA a Tauri y Expo cambiando solo el adaptador de almacenamiento local.

### Trade-offs y Mitigaciones
- **Límites de almacenamiento de IndexedDB en Safari/iOS:** iOS puede purgar datos de IndexedDB tras largos periodos sin uso si la PWA no está instalada. *Mitigación:* la verdad persistente siempre reside en Cloudflare D1 + R2; el almacenamiento local es una caché reconstruible desde `sync/pull` + Outbox de corta vida.
- **Idempotencia estricta:** Una mala red puede reenviar la misma mutación dos veces. *Mitigación:* registrar `mutation_id` procesados recientes por usuario (ventana de idempotencia) para evitar tareas o eventos duplicados.
