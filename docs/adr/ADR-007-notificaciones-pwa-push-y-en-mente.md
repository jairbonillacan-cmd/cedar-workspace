# ADR-007: Motor de notificaciones de 3 niveles, recordatorios "En mente", Web Push y Email

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Uno de los pilares diferenciadores de Cedar es recordar al usuario no solo citas con hora exacta, sino también **cosas que dejó "en mente" sin fecha definida**, sin caer en spam de notificaciones.

En Fase 1 (100% Web App / PWA), el sistema debe:
1. Disparar recordatorios puntuales con precisión al minuto (sin hacer *polling* costoso sobre toda la base de datos cada 60 segundos).
2. Orquestar *nudges* inteligentes y resúmenes matutinos respetando la **zona horaria IANA** y el horario de **No molestar (*Quiet Hours*)** de cada usuario.
3. Entregar avisos de forma confiable en escritorio y móvil mediante **Web Push (PWA)** y respaldo opcional por **correo electrónico**, dejando la arquitectura lista para **notificaciones nativas Tauri (Fase 2)** y **APNs/FCM vía Expo (Fase 3)**.

## Decisión

### 1. Motor de Programación por Usuario sobre Durable Object Alarms (`UserHubDO`)
En lugar de ejecutar un Cron global cada minuto escaneando tablas completas en D1, cada usuario utiliza la instancia SQLite-backed de su Durable Object (`env.USER_HUB.getByName(userId)`) para programar su próximo disparo exacto:

- La tabla `notification_jobs` en D1 almacena todos los recordatorios pendientes (`id`, `user_id`, `kind: 'exact' | 'in_mind_nudge' | 'daily_digest'`, `entity_id`, `scheduled_for_utc`, `status: 'pending' | 'sent' | 'snoozed' | 'cancelled'`, `attempt_count`).
- Cada vez que se crea, pospone o cancela una notificación del usuario, el Worker invoca vía RPC al `UserHubDO` para recalcular el próximo timestamp mínimo y ejecutar `this.ctx.storage.setAlarm(nextTimestampUtc)`.
- Cuando se dispara `alarm()` en el Durable Object:
  1. Consulta los jobs vencidos del usuario en D1.
  2. Evalúa las reglas anti-spam y `quiet_hours` en la zona horaria IANA del usuario (si cae en *No molestar* y no es alerta crítica, reprograma automáticamente al inicio del horario activo).
  3. Despacha a los canales habilitados del usuario.
  4. Calcula y programa la siguiente alarma (`setAlarm`).
- Un **Cloudflare Cron Trigger** de seguridad (cada 15–30 min) actúa como red de respaldo (*reconciler*) para detectar cualquier job pendiente que hubiera quedado sin alarma tras un fallo excepcional.

### 2. Reglas Anti-Spam para Recordatorios "En mente"
- **Disparo inicial:** Al guardar o confirmar un elemento *En mente* sin fecha, se programa un primer *nudge* suave (por defecto +48 a +72 horas, en una ventana activa del usuario).
- **Límite diario estricto:** Máximo **2 nudges de "En mente" por día** por usuario (el excedente se agrupa dentro del Resumen Matutino o se desplaza al día siguiente).
- **Backoff progresivo al posponer / ignorar:** Si el usuario ignora 2 *nudges* consecutivos del mismo ítem, el intervalo se duplica automáticamente (ej. 3 días → 6 días → 14 días) y sugiere archivarlo para evitar fatiga.
- **Acciones rápidas desde la notificación / bandeja:**
  - `Agendar hoy` (asigna fecha de hoy o abre selector rápido).
  - `Posponer 3 días` (reprograma `scheduled_for_utc`).
  - `Listo / Archivar` (marca completado y cancela futuros *nudges*).

### 3. Canales de Entrega Extensibles (`NotificationChannel`)

| Canal | Fase | Implementación técnica |
| :--- | :--- | :--- |
| **Bandeja In-App + WebSocket** | Fase 1 | Persistencia en `notifications` (D1) + empuje en vivo por `UserHubDO` si hay una sesión abierta. |
| **Web Push nativo (PWA)** | Fase 1 | Estándar **Web Push Protocol (RFC 8291 / VAPID)** firmado con **Web Crypto API** directamente desde Cloudflare Workers hacia los endpoints registrados por el Service Worker (`push_subscriptions` en D1). Compatible con Chrome/Edge/Firefox en escritorio/Android y Safari en iOS (PWA instalada). |
| **Correo electrónico (Resumen Matutino)** | Fase 1 | **Cloudflare Email Service** mediante binding nativo `send_email` en `wrangler.jsonc` (sin API keys externas). Exclusivamente transaccional y opt-in por usuario, siempre enviando cuerpo `html` y `text` desde dominio verificado (SPF/DKIM/DMARC). |
| **Notificaciones nativas SO (Windows/Mac)** | Fase 2/3 | Plugin de notificaciones de Tauri v2 alimentado por el WebSocket/sync del cliente de escritorio. |
| **Push Móvil Nativo (iOS/Android)** | Fase 3 | `ExpoPushChannel` (APNs / FCM) implementado sobre la misma interfaz `NotificationChannel`, registrando tokens en la misma tabla `push_subscriptions` con `channel_type = 'expo'`. |

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Cron global cada minuto escaneando D1** | Desperdicia lecturas de D1 cuando no hay nada que enviar y escala mal con miles de usuarios en distintas zonas horarias. |
| **Servicios SaaS de notificaciones (OneSignal / Knock / Novu)** | Añaden dependencias externas, costos por suscriptor/evento y complejidad innecesaria cuando Web Push + Cloudflare Email Service + Durable Object Alarms cubren el 100% de Fase 1 de forma nativa. |
| **Solo notificaciones dentro del navegador abierto** | Incumple la expectativa básica de una app de recordatorios: avisar aunque la pestaña esté cerrada. |

## Consecuencias

### Positivas
- **Precisión exacta al minuto con costo cercano a cero:** Durable Object Alarms solo se despiertan cuando un usuario realmente tiene un aviso programado.
- **Confiabilidad real en iOS durante Fase 1 Web:** Combinar guía de instalación PWA (Web Push iOS) + correo matutino opcional garantiza que ningún usuario iOS quede sin recordatorios antes de la Fase 3 móvil.
- **Protección contra fatiga de alertas:** Las reglas de *Quiet Hours*, tope diario y backoff hacen que los *nudges* se sientan útiles y respetuosos.

### Trade-offs y Mitigaciones
- **Suscripciones Web Push caducadas (`404` / `410 Gone`):** Los navegadores rotan o invalidan endpoints push. *Mitigación:* marcar automáticamente como revocada cualquier suscripción que responda `404`/`410` y re-sincronizar silenciosamente la suscripción al abrir la PWA.
- **Limitaciones de acciones interactivas en Web Push de iOS:** iOS Safari tiene soporte más restringido de botones directos en la notificación push que Android/Chrome. *Mitigación:* hacer que tocar la notificación abra un deep link directo (`/inbox?nudge=<id>`) con los 3 botones grandes de acción inmediata.
