# ADR-002: Arquitectura de Backend 100% sobre la plataforma Cloudflare

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Cedar necesita un backend seguro, rápido y extremadamente económico para operar en solitario desde una beta gratuita hasta producción comercial, cubriendo:
1. API REST/RPC tipada de baja latencia global.
2. Base de datos relacional para notas, tareas, eventos, conexiones OAuth y cuotas.
3. Almacenamiento de archivos de audio (notas de voz reproducibles) sin penalización por ancho de banda de salida (*egress*).
4. Procesamiento asíncrono con reintentos (transcripción STT → extracción LLM → embeddings → sincronización de calendario).
5. Sincronización en tiempo real entre dispositivos y disparo exacto de recordatorios programados.
6. Envío de correos transaccionales (verificación de cuenta y resumen matutino opcional).
7. Protección perimetral (WAF, DDoS, Rate Limiting, protección anti-bot) sin administrar servidores.

## Decisión

Consolidar **el 100% de la infraestructura de backend, almacenamiento, mensajería, correo y edge security sobre Cloudflare**:

| Responsabilidad | Servicio Cloudflare | Justificación |
| :--- | :--- | :--- |
| **API HTTP y routing** | **Cloudflare Workers + Hono** | Arranque sin cold starts perceptibles, tipado estricto con Zod/Hono RPC, coste base USD \$5/mes en producción. |
| **Base de datos relacional + FTS** | **Cloudflare D1 (SQLite) + Drizzle ORM** | SQL relacional ACID, soporte nativo de `FTS5` para búsqueda de texto completo y migraciones versionadas con Drizzle. |
| **Almacenamiento de audio** | **Cloudflare R2** | Almacenamiento compatible con S3 con **cero costo de egress** al reproducir notas de voz; cargas directas vía URLs prefirmadas (sin saturar la memoria del Worker). |
| **Búsqueda semántica** | **Cloudflare Vectorize** | Índice vectorial gestionado integrado por binding directo al Worker. |
| **Pipelines asíncronos** | **Cloudflare Queues / Workflows** | Desacoplan la respuesta HTTP inmediata de tareas lentas (STT, LLM, embeddings, webhooks de calendario) con reintentos y Dead Letter Queues (DLQ). |
| **Sync en vivo y alarmas exactas** | **Cloudflare Durable Objects (SQLite)** | Un Durable Object por usuario (`env.USER_HUB.getByName(userId)`) gestiona WebSockets con Hibernation API y Alarmas precisas al minuto para notificaciones. |
| **Tareas programadas globales** | **Cloudflare Cron Triggers** | Limpieza de recursos huérfanos, renovación de canales webhook de Google Calendar y barrido de seguridad de resúmenes diarios. |
| **Correo transaccional** | **Cloudflare Email Service (`send_email`)** | Binding nativo sin API keys externas para correos de verificación y resumen matutino opcional (siempre enviando versión `html` y `text` desde dominio verificado). |
| **Orquestación de IA** | **Cloudflare AI Gateway + Workers AI** | Observabilidad, métricas de costo, caché, rate limiting y ejecución nativa de Whisper y embeddings `bge-m3`. |
| **Seguridad perimetral** | **Cloudflare WAF + Rate Limiting + Turnstile** | Mitigación de bots y abuso de cuotas en el borde antes de consumir CPU o créditos de IA. |

### Estándares de configuración y ejecución en Workers
- **Configuración moderna:** `wrangler.jsonc` como fuente de verdad, manteniendo `compatibility_date` actualizada (`2026-12-06` al inicializar el proyecto) y habilitando `nodejs_compat` solo si alguna librería estrictamente lo requiere.
- **Tipos sincronizados:** Ejecutar `wrangler types` tras cada cambio de bindings; prohibido mantener interfaces `Env` manuales duplicadas o usar `any`.
- **Observabilidad obligatoria desde el día 1:** Configurar explícitamente `observability.enabled: true` y `observability.traces.enabled: true` en `wrangler.jsonc`, emitiendo logs JSON estructurados con `requestId` y `userId` (sin registrar contenido sensible de notas en logs de producción).
- **Streaming y memoria:** Nunca cargar audios completos en RAM dentro del Worker si se puede operar con URLs prefirmadas de R2 o streams (`ReadableStream`).
- **Durable Objects modernos:** Declarar clases con almacenamiento SQLite (`new_sqlite_classes` en migraciones de Wrangler), usar métodos **RPC** tipados y `ctx.blockConcurrencyWhile()` únicamente para inicialización de esquema en el constructor.
- **Secretos:** Toda credencial (OAuth, claves VAPID, claves de cifrado de tokens, API keys de LLM) se gestiona vía `wrangler secret put` en entornos cloud y `.dev.vars` (ignorado en Git) en local.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Cloudflare + Supabase (Postgres/Auth)** | Excelente ergonomía en Postgres/`pgvector`, pero eleva el costo base en producción (~USD \$25+/mes en plan Pro de Supabase frente a USD \$5/mes en Cloudflare) y divide la operación entre dos proveedores. |
| **Backend tradicional (Fastify/NestJS + RDS + Redis/BullMQ + S3)** | Mayor carga de DevOps, costos fijos más altos para un solo desarrollador y cobros de egress en S3 al servir audios. |
| **Firebase (Firestore + Cloud Functions)** | Modelo documental menos adecuado para consultas relacionales de calendario/tareas y búsqueda híbrida SQL + vectorial. |

## Consecuencias

### Positivas
- **Costo operativo mínimo:** ~USD \$0 en desarrollo y ~USD \$5/mes en el plan Workers Paid para operar miles de usuarios activos (más costo variable mínimo de IA externa).
- **Un solo ecosistema y despliegue:** Un único proveedor, panel, CLI (`wrangler`), seguridad perimetral y bindings sin latencia de red extra.
- **Arquitectura preparada para escala global:** Workers, R2 y Durable Objects escalan automáticamente sin gestionar servidores.

### Trade-offs y Mitigaciones
- **D1 y Vectorize son servicios independientes (eventual consistency entre ambos):** Si se actualiza o borra una nota en D1, el vector en Vectorize debe actualizarse/eliminarse de forma confiable. *Mitigación:* todo cambio relevante en notas publica un mensaje idempotente en Cloudflare Queues / Workflows con reintentos y DLQ; al borrar una cuenta se ejecuta un Workflow de purga verificada en D1 + R2 + Vectorize.
- **Límites de CPU y memoria por invocación en Workers:** *Mitigación:* delegar audio por URLs prefirmadas de R2 y ejecutar STT/LLM/embeddings dentro de consumidores de Queues o Workflows duraderos (nunca bloqueando el hilo HTTP del usuario).
