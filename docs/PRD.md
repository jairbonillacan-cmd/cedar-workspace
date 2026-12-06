# PRD — Cedar (v1.0 MVP)

| Campo | Valor |
| :--- | :--- |
| **Nombre clave interno** | Cedar (`cedar-workspace`) |
| **Versión del documento** | 1.0 |
| **Fecha** | 2026-12-06 |
| **Estado** | Aprobado para diseño técnico e implementación |
| **Alcance inicial** | Fase 1 (MVP v1.0): 100% Web App (PWA instalable) |
| **Modelo de desarrollo** | Solo developer asistido por agentes de IA |

> **Nota de configuración:** La identidad visual pública (nombre comercial, dominio, iconos y textos legales) se inyecta mediante variables de entorno en tiempo de compilación y despliegue. Este documento utiliza el nombre clave interno **Cedar**.

---

## 1. Resumen Ejecutivo y Visión

**Cedar** es una aplicación de productividad personal centrada en la **captura sin fricción** (texto, voz, imágenes y PDFs) que utiliza inteligencia artificial opcional para transformar pensamientos, capturas y documentos en **tareas accionables, eventos de calendario y recordatorios suaves** sobre cosas que el usuario dejó *"en mente"*.

### El problema que resuelve
1. **Las apps de notas rápidas** (Apple Notes, Google Keep, blocs de notas) permiten anotar en 2 segundos, pero los compromisos y pendientes mueren enterrados en texto plano.
2. **Los gestores de tareas y calendarios inteligentes** (Motion, Akiflow, Notion) tienen demasiada fricción para soltar una idea rápida al vuelo y suelen exigir configuración manual constante.
3. **Los bots de mensajería** resultan cómodos para mandar un audio, pero no ofrecen un espacio de trabajo ordenado en escritorio/web para revisar notas, editar transcripciones y ver la agenda integrada.

### Propuesta de valor
> *"Abre, escribe o dicta lo que traes en la cabeza en 2 segundos. Si quieres, la IA lo convierte en tareas y agenda con 1 clic — y te recuerda suavemente aquello que no tenía fecha exacta para que nada se te olvide."*

---

## 2. Usuario Objetivo y Casos de Uso

### Perfil principal (MVP v1.0)
* **Usuario individual de productividad personal** (profesionales independientes, empleados de conocimiento, estudiantes o cualquier persona con alta carga mental diaria).
* **Idioma y contexto inicial:** Interfaz en **español** optimizada para expresiones cotidianas y fechas relativas en Latinoamérica y España (*"el jueves que viene"*, *"en quince días"*, *"mañana antes de comer"*, *"al rato"*), con arquitectura **i18n** preparada desde el inicio y comprensión automática de **Español, Inglés y Spanglish** por parte de la IA.

### Casos de uso prioritarios
1. **Vuelco mental por voz o texto (*Brain Dump*):** El usuario abre Cedar, dicta 45 segundos sobre 3 pendientes y 1 cita, y la IA genera 3 tareas y 1 evento propuesto sin tener que llenar formularios.
2. **Nota pura sin planificar:** El usuario solo quiere anotar una idea, lista o referencia; deja apagado el toggle de IA y Cedar se comporta como un bloc de notas ultrarrápido con auto-etiquetado y búsqueda semántica.
3. **Pendientes "en mente" sin fecha:** El usuario escribe *"investigar seguro del coche"* o *"pensar regalo de cumpleaños"*. Cedar lo clasifica como *En mente* y programa recordatorios suaves (*nudges*) o lo incluye en el resumen matutino hasta que el usuario lo agenda, pospone o completa.
4. **Consulta por memoria natural:** Semanas después, el usuario busca *"¿qué anoté sobre el dentista?"* y recupera tanto coincidencias exactas como notas semánticamente relacionadas.

---

## 3. Principios de Producto y Modelo Mental

1. ***Notes-first*, cero fricción al abrir:** Al iniciar la app, el usuario entra directo a capturar una nueva nota (texto o micrófono en 1 toque) y ver sus notas recientes. No existen carpetas obligatorias ni formularios previos.
2. **IA bajo control del usuario (*Human-in-the-loop*):**
   * Cada nota tiene un toggle claro de **"Planear con IA"** (valor predeterminado configurable por el usuario).
   * Por defecto, la IA propone tarjetas debajo de la nota para aprobar en **1 clic** (*Aceptar todo*, editar individualmente o descartar), evitando contaminar el calendario con errores.
   * Quien prefiera automatización total puede activar el **modo automático** en ajustes (creación directa con banner temporal de *Deshacer*).
3. **Notificaciones útiles, nunca invasivas:** Control anti-spam estricto con límite de *nudges* y horario de *No molestar* (*Quiet Hours*).
4. **Privacidad y confianza primero:** Cero entrenamiento de modelos de IA con las notas del usuario (*Zero Data Retention* en proveedores externos) y borrado total verificable de cuenta, audios y vectores.
5. **Offline rápido, autoridad en servidor:** El usuario siempre puede abrir, leer y capturar aunque pierda señal, pero toda operación de IA, cuotas y sincronización se autoriza en el backend.

---

## 4. Roadmap por Fases

Para maximizar la velocidad de validación siendo un desarrollo en solitario asistido por IA, el producto se construye en un **monorepo TypeScript** con entrega secuencial:

| Fase | Versión | Plataformas | Enfoque principal |
| :--- | :--- | :--- | :--- |
| **Fase 1 (Este PRD)** | **v1.0 MVP** | **Web App (PWA instalable)** responsive para escritorio y móvil | Backend completo en Cloudflare, captura texto/voz/imágenes/PDFs, IA multimodal (OpenRouter ZDR), tareas, calendario interno + Google Calendar, Web Push + email matutino, búsqueda híbrida, cuotas de beta gratuita. |
| **Fase 2** | **v1.1** | **Escritorio Windows (Tauri v2 / Rust)** + Monetización | Empaquetado nativo en Rust sobre la misma UI web (atajo global de teclado, tray icon, SQLite local), activación de pagos Freemium Pro (Stripe) y adaptadores de Apple Calendar / Outlook. |
| **Fase 3** | **v1.2** | **Móvil iOS y Android (Expo / React Native)** + **macOS (Tauri v2)** | Clientes móviles nativos con widgets, grabación nativa y push APNs/FCM + versión macOS Tauri, reutilizando el 100% del backend, contratos API y paquetes compartidos del monorepo. |

---

## 5. Alcance Funcional del MVP (Fase 1 — v1.0 Web / PWA)

### Flujo Principal del Usuario

```mermaid
flowchart LR
    A["Abrir Cedar (Web/PWA)"] --> B["Captura instantánea (Texto, Voz <= 5 min, Imágenes o PDF)"]
    B --> C{"¿Toggle IA activo?"}
    C -- "No" --> D["Guardar Nota + Adjuntos R2 + Auto-etiquetas + Indexar búsqueda"]
    C -- "Sí" --> E["Pipeline IA en Cloudflare (STT / PDF->MD / Visión -> OpenRouter ZDR JSON)"]
    E --> F["Tarjetas propuestas bajo la nota (Tareas, Eventos, En mente)"]
    F --> G{"Confirmación usuario (o Modo Auto)"}
    G -- "Aceptar / Editar" --> H["Crear Tareas + Sincronizar Google Calendar + Programar alertas/nudges"]
    G -- "Descartar" --> D
```

### 5.1 Módulo de Captura Rápida (Texto, Voz, Imágenes y PDFs)
* **RF-01 — Captura inmediata:** Pantalla principal *Notes-first* con compositor rápido siempre accesible (botón principal y atajo de teclado dentro de la app, ej. `N` o `Ctrl/Cmd + K`).
* **RF-02 — Notas de texto enriquecido ligero:** Soporte para texto plano/Markdown básico, listas con checkboxes y guardado automático con debounce.
* **RF-03 — Notas de voz (hasta 5 minutos):**
  * Grabación desde el navegador (MediaRecorder en formato comprimido Opus/WebM o MP4/AAC según soporte del navegador) con indicador visual de onda, temporizador y pausa/reanudación.
  * Límite duro en MVP de **5 minutos por nota de voz** (con aviso al llegar a 4:30).
  * El audio se sube a almacenamiento en la nube (R2) para reproducción posterior dentro de la nota.
* **RF-04 — Transcripción editable:** Al finalizar la grabación, el backend transcribe el audio y muestra el texto en la nota junto al reproductor de audio. El usuario puede editar la transcripción y pulsar **"Re-analizar con IA"** sin volver a transcribir el audio.
* **RF-05 — Adjuntos visuales y documentos (Imágenes y PDFs):**
  * El usuario puede adjuntar o pegar (`Ctrl+V` / arrastrar / cámara móvil en PWA) hasta **3 imágenes** (PNG/JPEG/WebP, comprimidas antes de subir) o **1 archivo PDF** (≤ 10 MB, hasta 15 páginas en MVP) dentro de una nota (ej. fotos de pizarrones, apuntes a mano, recibos, flyers de eventos, horarios o reservas).
  * Los adjuntos se almacenan en **Cloudflare R2** con acceso privado vía URLs firmadas y se analizan mediante **visión nativa / extracción Markdown** para extraer fechas, montos, tareas y citas.
* **RF-06 — Captura offline (*Outbox*):** Si no hay conexión, las notas de texto y hasta **5 adjuntos/grabaciones pendientes en cola** se guardan localmente en IndexedDB y se sincronizan/procesan automáticamente al recuperar internet.

### 5.2 Módulo de Extracción y Planificación con IA
* **RF-07 — Toggle de IA por nota:** Control visible en el compositor (`Planear con IA: ON/OFF`), inicializado según la preferencia global del usuario.
* **RF-08 — Extracción estructurada multimodal:** Cuando se procesa una nota con IA, el sistema recibe el texto (o transcripción), las imágenes/contenido extraído de PDFs adjuntos, la fecha/hora actual en la zona horaria del usuario y un resumen de disponibilidad (*free/busy*) de los próximos 7 días, y produce un payload validado que incluye:
  * **Título corto sugerido** (si la nota no tenía título) y **resumen breve** (para notas largas).
  * **Etiquetas sugeridas** (1 a 3 etiquetas cortas en español o idioma de la nota).
  * **Tareas propuestas:** título accionable, descripción breve, prioridad (`low | medium | high`), fecha límite sugerida (opcional), duración estimada (opcional) y subtareas (opcional).
  * **Eventos de calendario propuestos:** título, fecha y hora de inicio/fin en la zona horaria del usuario, detección de posible choque con huecos ocupados y sugerencia de bloque libre alternativo.
  * **Elementos "En mente" (*Someday / Parking Lot*):** ideas o intenciones sin fecha explícita con una sugerencia de intervalo de *nudge* (ej. recordar en 2 o 3 días).
* **RF-09 — Bandeja de confirmación rápida (*Human-in-the-loop*):**
  * Las propuestas aparecen como tarjetas editables debajo de la nota con estado `proposed`.
  * Botón **"Aceptar todo"** en 1 clic, más acciones individuales (`Aceptar`, `Editar`, `Descartar`).
  * Opción en configuración: **"Auto-aceptar propuestas de IA"** (inserta directamente y muestra un toast de 8 segundos con botón *Deshacer*).
* **RF-10 — Trazabilidad nota ↔ ítem y reconciliación incremental:**
  * Cada tarea, evento o recordatorio creado conserva referencia a su nota de origen (`source_note_id`) y la frase exacta (`source_quote`); al pasar el cursor por una tarea en escritorio, se ilumina la cita correspondiente dentro de la nota.
  * Al editar una nota ya procesada y re-ejecutar la IA, el motor realiza **reconciliación incremental** comparando contra las tareas existentes vinculadas a esa nota para actualizar o mantener elementos **sin duplicarlos**.
* **RF-10b — Transparencia de actividad de IA:** Modal compacto *"Actividad y Créditos"* donde el usuario puede consultar el historial reciente de ejecuciones sobre una nota (qué cambios se aplicaron y cuántos créditos se consumieron).

### 5.3 Módulo de Tareas y Vista "Hoy"
* **RF-11 — Vistas de tareas:** Pestaña **Tareas** con conmutador **Lista ↔ Tablero Kanban** (arrastre físico entre estados *Pendiente / En proceso / Hecha*) y filtros claros: *Hoy*, *Próximas*, *En mente (sin fecha)* y *Completadas*.
* **RF-12 — Operaciones básicas y detalle de tarea:** Crear tareas manualmente, marcar como completada, editar fecha/prioridad, añadir subtareas anidadas, posponer rápido (*Mañana*, *Esta tarde*, *Próxima semana*), abrir modal de detalle con nota embebida y eliminar.

### 5.4 Módulo de Calendario Interno y Google Calendar
* **RF-13 — Calendario integrado:** Pestaña **Calendario** con vistas de **Día**, **Semana** y **Agenda**, mostrando tanto eventos creados en Cedar como eventos sincronizados desde Google Calendar y tareas con horario asignado.
* **RF-14 — Conexión OAuth con Google Calendar:**
  * Vinculación opcional desde ajustes u onboarding (la app sigue funcionando 100% con su calendario interno si el usuario no conecta Google).
  * Sincronización **bidireccional** de eventos (crear/editar/cancelar en Cedar refleja en Google Calendar y cambios en Google Calendar se reflejan en Cedar mediante *sync tokens* y notificaciones push de canal/webhook).
  * Lectura de disponibilidad (*free/busy*) para informar a la IA cuando sugiere horarios.
  * Opción de elegir en qué calendario secundario o principal de Google escribir los eventos de Cedar.

### 5.5 Módulo de Notificaciones Inteligentes y "En mente"
* **RF-15 — Niveles de notificación:**
  1. **Alertas puntuales:** Disparo exacto para recordatorios de tareas y eventos (con anticipación configurable, ej. 10 min antes).
  2. ***Nudges* suaves de "En mente":** Para elementos sin fecha marcados como *En mente*, Cedar programa un recordatorio no intrusivo (por defecto a los 2–3 días, configurable; máximo **2 nudges diarios** para evitar fatiga). Cada aviso ofrece acciones rápidas: *Agendar hoy*, *Posponer 3 días* o *Marcar listo / Archivar*.
  3. **Resumen matutino diario:** Resumen configurable a la hora local del usuario (ej. 8:00 AM) con sus eventos del día, tareas prioritarias y hasta 3 elementos *"En mente"*.
* **RF-16 — Horario de *No molestar* (*Quiet Hours*):** Rango configurable por el usuario (por defecto 22:00 a 08:00 hora local) durante el cual no se envían *nudges* ni resúmenes (solo alertas críticas explícitas si el usuario lo permite).
* **RF-17 — Canales en Fase 1 (Web/PWA):**
  * **Web Push nativo (Service Worker + VAPID)** compatible con navegadores de escritorio, Android e iOS (PWA instalada en pantalla de inicio).
  * **Correo electrónico opcional** para el resumen matutino diario (transaccional, activable/desactivable en ajustes).
  * **Bandeja in-app** con historial de avisos no leídos y acciones rápidas.

### 5.6 Módulo de Auto-organización y Búsqueda Híbrida
* **RF-18 — Etiquetas automáticas sin carpetas:** La IA asigna etiquetas a cada nota; el usuario puede crear, renombrar, añadir o quitar etiquetas manualmente y filtrar por etiqueta.
* **RF-19 — Búsqueda híbrida instantánea:** Barra de búsqueda única que combina resultados por texto exacto (FTS5) y coincidencia semántica por significado (Vectorize) sobre notas, transcripciones, texto extraído de imágenes/PDFs y tareas.

### 5.7 Autenticación, Cuotas y Privacidad
* **RF-20 — Registro e inicio de sesión:** Email + contraseña (con verificación de correo) y acceso con Google (OAuth). Protección anti-bot (Turnstile) en registro/login.
* **RF-21 — Motor de créditos unificados en servidor:** Seguimiento mensual por usuario en backend de un saldo único de **Créditos IA** (consumidos por extracciones, transcripciones, visión de imágenes y PDFs) + cuota de almacenamiento R2. Visualización transparente del consumo en la barra `CreditMeter` y en *Ajustes → Uso y Créditos*.
* **RF-22 — Exportación y borrado total:** El usuario puede exportar sus notas/tareas en JSON/Markdown y eliminar definitivamente su cuenta con borrado en cascada de base de datos, archivos adjuntos en R2, vectores en Vectorize y revocación de tokens de Google Calendar.

---

## 6. Explícitamente Fuera de Alcance en MVP (v1.0)

Para proteger la fecha de lanzamiento, los siguientes puntos **no** forman parte de la Fase 1:
* Pasarela de pagos activa (Stripe, Apple IAP, Google Play Billing) — *planificada para Fase 2 (v1.1)*.
* Aplicaciones empaquetadas de escritorio (Tauri Windows/macOS) y móvil (Expo iOS/Android) — *Fases 2 y 3*.
* Integraciones con Apple Calendar (EventKit/CalDAV) y Microsoft Outlook — *Fase 2 (la arquitectura sí incluye el patrón adaptador desde v1.0)*.
* Grabaciones largas de reuniones/clases (> 5 min) o bots que ingresen a Zoom/Meet/Teams.
* Auto-reprogramación dinámica automática de toda la agenda (estilo Motion).
* Espacios compartidos, asignación de tareas a terceros o colaboración multiusuario.
* Recordatorios por geolocalización (*geofencing*) y bots de WhatsApp/Telegram.

---

## 7. Modelo de Datos Conceptual

```mermaid
erDiagram
    USER ||--o{ NOTE : owns
    USER ||--o{ TASK : owns
    USER ||--o{ CALENDAR_EVENT : owns
    USER ||--o{ CALENDAR_CONNECTION : connects
    USER ||--o{ TAG : owns
    USER ||--o{ NOTIFICATION_JOB : schedules
    USER ||--o{ PUSH_SUBSCRIPTION : registers
    USER ||--o{ USAGE_LEDGER : tracks

    NOTE ||--o{ NOTE_ATTACHMENT : attaches
    NOTE ||--o{ AI_EXTRACTION : produces
    NOTE ||--o{ TASK : "source_note_id"
    NOTE ||--o{ CALENDAR_EVENT : "source_note_id"
    NOTE }o--o{ TAG : tagged_with
    CALENDAR_CONNECTION ||--o{ CALENDAR_EVENT : syncs
```

---

## 8. Requisitos No Funcionales (NFRs)

| Categoría | Objetivo / Criterio |
| :--- | :--- |
| **Rendimiento UI** | Carga interactiva inicial (FCP/LCP) < 1.5 s en 4G; creación/escritura de nota local percibida en < 50 ms (optimista sobre caché IndexedDB); animaciones fluidas a 60 fps. |
| **Latencia de IA** | Extracción de nota de texto: p95 < 4 s. Transcripción de audio de 1 min + extracción: p95 < 10 s (procesamiento asíncrono con estado en vivo vía WebSocket). |
| **Offline y Sync** | Lectura de notas recientes y captura de texto + hasta 5 audios sin conexión; resolución de conflictos *Last-Write-Wins* por entidad; autoridad estricta de cuotas y sesión en servidor. |
| **Seguridad** | TLS 1.3 en tránsito, cifrado en reposo en Cloudflare, tokens OAuth de terceros cifrados a nivel aplicación (AES-GCM), rate limiting por IP y usuario, cero secretos en cliente. |
| **Privacidad IA** | Uso exclusivo de endpoints con política *Zero Data Retention* (sin entrenamiento); purga completa al borrar nota o cuenta. |
| **Internacionalización** | Interfaz en español (`es`) con todas las cadenas externalizadas en `packages/i18n` para habilitar inglés (`en`) sin refactorización. Zona horaria IANA por usuario respetada en cada cálculo de fecha. |
| **Desacoplamiento de Marca** | Nombre visible, dominio, metadatos PWA y prompts de producción inyectables mediante entorno/secretos sin acoplarlos al repositorio público. |
| **Observabilidad** | Logs JSON estructurados y trazas distribuidas habilitadas en Cloudflare Workers + métricas de costo y latencia en Cloudflare AI Gateway. |

---

## 9. Modelo de Créditos Unificados y Base de Monetización

En lugar de fraccionar la experiencia con múltiples contadores rígidos separados, Cedar utiliza un **saldo único mensual de Créditos IA** respaldado internamente por un ledger exacto de tokens y costos en D1. Las funciones base sin IA son siempre ilimitadas y gratuitas.

### Tabla de consumo por acción
| Acción del usuario | Costo en Créditos | Costo real aprox. (DeepSeek V4.1 Flash ZDR + Workers AI) |
| :--- | :--- | :--- |
| Notas manuales, tareas, calendario manual y búsqueda | **0 créditos** (ilimitado) | ~USD \$0 |
| Extracción IA de nota de texto o reconciliación incremental | **1 crédito** | ~USD \$0.00025 |
| Nota de voz (transcripción STT + extracción IA) | **1 crédito / min** (redondeado arriba, máx. 5 min) | ~USD \$0.0007 / min |
| Imagen adjunta procesada con visión / OCR | **2 créditos / imagen** | ~USD \$0.0005 |
| Documento PDF procesado | **1 crédito** (digital) · **2 créditos c/5 págs** (escaneado) | ~USD \$0.0003 – \$0.001 |

### Planes de referencia (v1.0 Beta → v1.1 Monetización)
| Recurso | Beta Gratuita / Tier Free (v1.0) | Futuro Plan Pro (v1.1, ref. USD \$6–\$9/mes) |
| :--- | :--- | :--- |
| Notas manuales, tareas y calendario interno | Ilimitados | Ilimitados |
| **Créditos IA mensuales** | **100 créditos / mes** | **2,000 créditos / mes** (+ paquetes recargables opcionales en v1.2) |
| Almacenamiento de medios en R2 (audio, imágenes, PDFs) | 150 MB (máx. 3 imágenes o 1 PDF ≤ 10 MB/nota) | 5 GB |
| Búsqueda híbrida semántica | Incluida (con rate limit justo) | Incluida |
| Sincronización de calendarios externos | 1 cuenta Google Calendar | Múltiples cuentas + Apple Calendar y Outlook |

*Estimación de economía unitaria:* Un usuario Beta Free que agote el 100% de sus 100 créditos mensuales representa un costo variable máximo **< USD \$0.05/mes**. Un usuario Pro que agote los 2,000 créditos representa ~USD \$0.50–\$0.80 de costo variable, sosteniendo un **margen bruto superior al 85–90%** sobre el plan base de USD \$5/mes de Cloudflare Workers.

---

## 10. Métricas de Éxito del MVP

* **Métrica North Star:** Número de usuarios activos semanales que aceptan al menos **3 elementos planificados por IA** (tareas, eventos o *nudges*) por semana.
* **Activación (Día 1):** ≥ 60% de usuarios nuevos capturan al menos 1 nota (voz o texto) y aprueban ≥ 1 tarjeta sugerida en sus primeras 24 horas.
* **Calidad de IA:** Tasa de aceptación (aceptadas tal cual o con edición menor) ≥ 75% de las tarjetas propuestas.
* **Retención:** Retención D7 ≥ 30% y D30 ≥ 15% durante la beta.
* **Confiabilidad:** Tasa de éxito del pipeline asíncrono (STT + extracción) ≥ 99.0% con reintentos automáticos.

---

## 11. Riesgos Clave y Mitigaciones

| Riesgo | Impacto | Mitigación |
| :--- | :--- | :--- |
| **Verificación OAuth de Google Calendar:** Los scopes de escritura en Google Calendar requieren revisión de seguridad de Google antes de superar 100 usuarios externos. | Alto (bloquea beta abierta) | Iniciar el proceso de verificación de marca/app en Google Cloud Console desde que el flujo OAuth funcione en staging; mientras tanto operar en modo Testing (hasta 100 testers autorizados) y mantener el calendario interno 100% funcional sin Google. |
| **Web Push en iOS Safari:** Apple exige que el usuario instale la PWA en pantalla de inicio para recibir notificaciones Web Push. | Medio | Flujo guiado en UI móvil explicando en 2 pasos cómo instalar la PWA + respaldo del **resumen matutino por correo electrónico**. |
| **Ambigüedad en fechas relativas en español** (*"el otro martes"*, *"en la tarde"*). | Medio | Pasar siempre timestamp actual + zona horaria IANA + día de la semana al LLM, devolver nivel de confianza y mostrar confirmación *human-in-the-loop* antes de agendar. |
| **Abuso de cuentas gratuitas para consumir cuota de IA.** | Alto (costo) | Verificación de correo + Cloudflare Turnstile en registro + Rate Limiting por IP/usuario + validación estricta de cuotas en servidor + AI Gateway con topes globales de gasto. |
| **Exposición por repositorio público.** | Medio | Desacoplamiento estricto de marca y dominio por variables de entorno, exclusión de secretos y prompts productivos de Git, y opción de migrar el repositorio a privado antes del lanzamiento comercial masivo. |
