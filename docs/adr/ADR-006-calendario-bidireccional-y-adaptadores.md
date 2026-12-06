# ADR-006: Integración de calendarios con patrón adaptador y Google Calendar bidireccional

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Cedar debe mostrar una vista de calendario útil desde el primer día incluso si el usuario **no conecta ningún calendario externo**, y al mismo tiempo ofrecer **sincronización bidireccional con Google Calendar** y lectura de disponibilidad (*free/busy*) en Fase 1. En Fase 2 (v1.1) se sumarán **Apple Calendar** y **Microsoft Outlook**.

Las integraciones de calendario son notoriamente propensas a bucles infinitos de sincronización, fallos de expiración de webhooks, zonas horarias mal manejadas y bloqueos en el proceso de verificación OAuth de Google.

## Decisión

### 1. Calendario Interno como Ciudadano de Primera Clase + Patrón Adaptador (`CalendarProvider`)
- Cedar mantiene su propia tabla `calendar_events` en D1 como fuente local de eventos y caché unificada de eventos externos.
- Toda interacción con calendarios de terceros ocurre detrás de una interfaz común en `apps/api/src/integrations/calendar/`:

```typescript
export interface CalendarProvider {
  readonly providerId: "google" | "apple" | "outlook";
  listCalendars(conn: CalendarConnection): Promise<ExternalCalendar[]>;
  incrementalSync(conn: CalendarConnection, syncToken?: string): Promise<SyncResult>;
  upsertEvent(conn: CalendarConnection, event: InternalCalendarEvent): Promise<ExternalEventRef>;
  deleteEvent(conn: CalendarConnection, externalEventId: string): Promise<void>;
  getFreeBusy(conn: CalendarConnection, startIso: string, endIso: string): Promise<BusySlot[]>;
  registerWatch?(conn: CalendarConnection): Promise<WatchChannel>;
}
```

### 2. Implementación Fase 1: `GoogleCalendarAdapter`
- **Autorización incremental (OAuth 2.0):**
  - El login básico con Google NO pide permisos de calendario.
  - Solo cuando el usuario pulsa *"Conectar Google Calendar"* se solicitan los scopes mínimos necesarios (`https://www.googleapis.com/auth/calendar.events` y lectura de lista de calendarios/disponibilidad) con `access_type=offline` y `prompt=consent`.
  - Los `access_token` y `refresh_token` se cifran con **AES-256-GCM** antes de persistirse en D1.
- **Sincronización bidireccional confiable:**
  - **Cedar → Google (Push):** Al aceptar una tarjeta de evento o editar/cancelar un evento en Cedar, se guarda primero en D1 (`sync_status = 'pending'`) y se encola un job idempotente en Cloudflare Queues para llamar a Google Calendar API y guardar `external_event_id` y `external_etag`.
  - **Google → Cedar (Pull incremental):**
    - Se registra un canal webhook (`events.watch`) apuntando a un endpoint del Worker verificado mediante token secreto de canal (`X-Goog-Channel-Token`).
    - Al recibir una notificación de cambio, el Worker encola una sincronización incremental usando el `nextSyncToken` almacenado (evitando descargar todo el calendario en cada evento). Si Google responde `410 Gone` (token expirado), se realiza una resincronización acotada (ventana de -30 a +180 días).
    - Un **Cloudflare Cron Trigger diario** renueva canales `watch` próximos a vencer (Google caduca los canales periódicamente) y ejecuta un barrido de reconciliación ligera.
- **Prevención de bucles infinitos:**
  - Todo evento creado por Cedar inyecta `extendedProperties.private.cedarEventId` en Google Calendar y compara `etag` / `updated` antes de re-disparar escritura externa.
- **Disponibilidad (*Free/Busy*) para la IA:**
  - Los rangos ocupados de los próximos 7 días se cachean de forma ligera (TTL corto en D1/DO o derivados directamente de `calendar_events` sincronizados) para inyectarse al LLM sin latencia extra ni consumo excesivo de cuota de Google API.

### 3. Preparación para Fase 2 (Apple Calendar y Outlook) y Riesgo de Verificación Google
- **Google OAuth App Verification:** Como el scope `calendar.events` es considerado *sensible/restringido* por Google, la app operará en modo *Testing* (hasta 100 testers autorizados) durante la validación temprana mientras se tramita la verificación formal de Google con el dominio de producción, política de privacidad y video demostrativo.
- **Extensibilidad Fase 2:**
  - `OutlookCalendarAdapter`: Microsoft Graph API (`/me/calendarView/delta` + subscriptions) sobre la misma interfaz `CalendarProvider`.
  - `AppleCalendarAdapter`: CalDAV para Web/Windows + puente EventKit nativo cuando lleguen las apps iOS/macOS en Fase 3.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Agregador comercial de calendarios (ej. Nylas / Cronofy)** | Acelera conectores múltiples, pero introduce costo fijo/por cuenta conectada incompatible con una beta gratuita y un plan Freemium económico. |
| **Soportar Google + Apple + Outlook desde el MVP v1.0** | Triplica la superficie de OAuth, webhooks, edge cases de recurrencias (RRULE) y pruebas antes de validar el producto core. |
| **Solo exportación `.ics` de solo lectura** | No cumple la promesa central del producto (*"agregar tareas/citas automáticamente a tu calendario"*). |

## Consecuencias

### Positivas
- **Independencia operativa:** Si el usuario no conecta Google o revoca permisos, su calendario interno en Cedar sigue operando intacto.
- **Cero costos de terceros por usuario conectado:** Uso directo de Google Calendar API (gratuita dentro de cuotas amplias) con caché inteligente en D1.
- **Evolución limpia a Fase 2:** Añadir Outlook o Apple no modifica ni el esquema principal de eventos ni el pipeline de IA.

### Trade-offs y Mitigaciones
- **Eventos recurrentes (RRULE) y excepciones en Google Calendar:** Son complejos de modelar. *Mitigación:* en MVP v1.0, expandir instancias de eventos externos recurrentes dentro de la ventana sincronizada (`singleEvents=true` en lectura de agenda/disponibilidad) y soportar recurrencias básicas estándar (`DAILY`, `WEEKLY`, `MONTHLY`) al crear desde Cedar.
- **Revocación inesperada del refresh token por el usuario:** *Mitigación:* detectar `invalid_grant`, marcar la conexión como `needs_reauth` y mostrar un banner no intrusivo en la vista de Calendario para reconectar en 1 clic.
