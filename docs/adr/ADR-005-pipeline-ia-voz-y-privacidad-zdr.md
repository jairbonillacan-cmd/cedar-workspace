# ADR-005: Pipeline asíncrono multimodal (voz, imágenes, PDFs) vía Cloudflare AI Gateway + OpenRouter ZDR

- **Estado:** Aceptado (Actualizado v1.1)
- **Fecha:** 2026-12-06

## Contexto

El flujo central de Cedar convierte notas rápidas de **texto, voz (hasta 5 min), imágenes (fotos, capturas, recibos, notas escritas a mano) y documentos PDF** en **transcripciones editables, etiquetas, tareas, eventos de calendario y recordatorios "En mente"**, manteniendo:
1. **Costo unitario ultra-bajo** (objetivo < USD \$0.04 por usuario activo mensual en beta gratuita).
2. **Alta precisión en español natural y extracción visual (OCR / tablas / fechas en flyers o capturas)**.
3. **Privacidad comercial sólida (*Zero Data Retention* — ZDR):** ningún proveedor de IA debe entrenar modelos con las notas personales del usuario ni retener contenido; tampoco se permiten proveedores provisionales sin revisión de seguridad.
4. **Resiliencia:** no bloquear peticiones HTTP ni perder adjuntos si un proveedor externo sufre latencia o caída temporal.
5. **Desacoplamiento del repositorio público:** mantener los prompts productivos afinados fuera del código público.

## Decisión

Implementar un **pipeline asíncrono desacoplado** sobre **Cloudflare Workflows / Queues**, con todo el tráfico de extracción multimodal enrutado desde **Cloudflare AI Gateway → OpenRouter** forzando `"provider": { "zdr": true }` en cada petición y utilizando **`deepseek/deepseek-v4.1-flash`** como modelo principal y **`anthropic/claude-haiku-5.5`** (Bedrock/Vertex ZDR) como fallback:

### 1. Flujo del Pipeline Multimodal (Voz, Imágenes, PDFs y Texto)

```mermaid
flowchart LR
    A["Cliente (Web/PWA)"] -- "1. PUT audio/imagen/PDF comprimido" --> B["Cloudflare R2 (URL prefirmada)"]
    A -- "2. POST /v1/notes (ai_enabled=true)" --> C["Worker Hono + D1 (reserva atómica cuota)"]
    C -- "3. Encolar job" --> D["Cloudflare Workflow / Queue"]
    D -- "Paso A1 (voz)" --> E["STT: Workers AI Whisper"]
    D -- "Paso A2 (PDF digital)" --> F["Workers AI toMarkdown (100% gratis y local en CF)"]
    D -- "Paso A3 (PDF escaneado / Imágenes)" --> G["Imágenes comprimidas desde R2"]
    E & F & G -- "Paso B (Texto + Imágenes)" --> H["AI Gateway -> OpenRouter (zdr:true) -> DeepSeek V4.1 Flash"]
    H -- "Tarjetas estado 'proposed' (validadas Zod)" --> I["D1"]
    I -- "Paso C (paralelo)" --> J["Workers AI bge-m3 -> Vectorize"]
    I -- "Notificar cliente" --> K["UserHubDO (WebSocket SYNC_HINT)"]
```

- **¿Por qué desacoplar STT y conversión de PDF del paso LLM?**
  1. El PRD requiere **transcripción editable** junto al reproductor de audio: al persistir el texto transcrito, si el usuario corrige una palabra o pulsa *"Re-analizar con IA"*, solo se vuelve a ejecutar el Paso B (LLM), sin pagar STT dos veces.
  2. **PDFs 100% ZDR y sin costo adicional de plugins externos:** `deepseek/deepseek-v4.1-flash` recibe nativamente **texto e imágenes**, no archivos `.pdf` crudos; y los plugins externos `file-parser` de OpenRouter quedan fuera de la garantía ZDR de proveedores. Por ello:
     - **PDFs con texto digital:** se convierten a Markdown directamente dentro de Cloudflare usando **Cloudflare Workers AI (`env.AI.toMarkdown`)** sin costo extra ni salida a terceros.
     - **PDFs escaneados (solo imagen):** el cliente Web/PWA (o preprocesador) renderiza las páginas relevantes a imágenes WebP/JPEG comprimidas (límite MVP: hasta 15 páginas, máximo 6 imágenes clave enviadas al LLM o por lotes) y las envía directo a la **visión nativa** de DeepSeek V4.1 Flash bajo `zdr: true`.

### 2. Selección de Modelos y Proveedores (v1.0)

| Etapa | Proveedor Principal | Fallback / Alternativa | Privacidad y Costo |
| :--- | :--- | :--- | :--- |
| **STT (Voz → Texto)** | **Cloudflare Workers AI** (`@cf/openai/whisper-large-v3-turbo`) | **Groq** (`whisper-large-v3-turbo` ZDR, opcional) | 10,000 neurons/día gratis en Workers AI; ~USD \$0.00045/min en escala. |
| **Extracción Multimodal (Texto + Imágenes + PDF-MD → JSON)** | **OpenRouter (`zdr: true`) → `deepseek/deepseek-v4.1-flash`** (arquitectura CED con visión nativa, 19+ proveedores ZDR verificados: Together, Fireworks, DeepInfra, Baseten, CoreWeave, Modal, etc.) | **OpenRouter (`zdr: true`) → `anthropic/claude-haiku-5.5`** (Bedrock/Vertex ZDR) o `qwen/qwen4-35b-a3b` ZDR | ~USD \$0.02 / MTok input y ~USD \$0.20 / MTok output; costo por nota típica < USD \$0.00025. |
| **Conversión PDF → Markdown** | **Cloudflare Workers AI (`env.AI.toMarkdown`)** | Render de páginas a imagen comprimida → Visión nativa DeepSeek V4.1 Flash | Gratis dentro de Cloudflare y 100% ZDR. |
| **Embeddings (Búsqueda semántica)** | **Cloudflare Workers AI** (`@cf/baai/bge-m3`) | Reindexación desacoplada vía Queue | Multilingüe optimizado para español/inglés; corre nativo en Cloudflare. |

### 3. Reglas de Enrutamiento OpenRouter + Cloudflare AI Gateway
- **Endpoint único:** `https://gateway.ai.cloudflare.com/v1/{account_id}/{gateway_id}/openRouter/chat/completions`.
- **Restricción ZDR en cada request:** Enviar siempre `"provider": { "zdr": true, "allow_fallbacks": true }` + configuración a nivel de cuenta OpenRouter con ZDR activo, *Data Training* apagado y *Provisional Providers* apagado.
- **Control de *Thinking* / Razonamiento:**
  - **Desactivado por defecto** para notas cortas/estándar (minimiza latencia < 2 s y evita multiplicar 4x–6x los tokens de salida).
  - **Nivel `low` condicional** únicamente para entradas largas/densas (transcripciones > 3 min o múltiples imágenes/páginas de PDF con varios compromisos cruzados).
- **Temperatura:** `0.0`–`0.1` para extracción determinista de OCR y fechas sin alucinaciones creativas.

### 4. Contrato de Extracción Estructurada y Contexto Temporal
- Toda llamada al LLM incluye en contexto:
  - `current_datetime_iso` + `day_of_week` + `user_timezone` (IANA, ej. `America/Mexico_City`).
  - `user_locale` (`es`, `en`), lista de hasta 30 etiquetas frecuentes del usuario y preferencias de jornada.
  - Resumen compacto de bloques ocupados (*free/busy*) de los próximos 7 días (solo rangos horarios, **nunca** títulos de eventos privados externos innecesarios).
- La respuesta se valida estrictamente contra un **esquema Zod** en `packages/domain`:
  - `suggested_title`, `summary`, `extracted_text_from_media` (si hubo imágenes/OCR), `tags[]`, `tasks[]` (con `confidence`), `calendar_events[]` (con `start_iso`, `end_iso`, `conflict_detected`, `suggested_slot`), `in_mind_items[]` (con `suggested_nudge_days`).
- Si el LLM devuelve JSON inválido o fuera de esquema, el Worker realiza **1 reintento automático de reparación** (o fallback a `anthropic/claude-haiku-5.5`) antes de marcar fallo y devolver la cuota reservada.

### 5. Privacidad, Retención y Prompts Desacoplados
- **Zero Data Retention (ZDR) de punta a punta:** Tanto los proveedores de OpenRouter (`zdr: true`) como Cloudflare AI Gateway (sin almacenar payloads sensibles en logs de producción) cumplen política de no retención ni entrenamiento.
- **Prompts productivos fuera del repo público:** El repositorio público contiene únicamente el contrato Zod (`ExtractionOutputSchema`) y un prompt base genérico para desarrollo local. Los prompts optimizados de producción se cargan desde **Cloudflare KV/Secrets privados**.
- **Borrado en cascada:** Al eliminar una nota o una cuenta, un Workflow de purga elimina: (1) registro y extracciones en D1, (2) audios, imágenes y PDFs en R2, (3) vectores en Vectorize y (4) revoca credenciales OAuth si aplica.
- **Compresión de imágenes antes de subir:** `apps/web` redimensiona/comprime imágenes (máx. 1600 px lado largo, WebP/JPEG calidad ~80%) antes de enviarlas a R2 para reducir costo de almacenamiento y tokens de visión sin perder legibilidad OCR.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Plugin `file-parser` (`mistral-ocr`) de OpenRouter para PDFs** | Los plugins externos quedan excluidos de las garantías ZDR de proveedor y añaden costo fijo por página (\$2/1,000 págs) cuando `env.AI.toMarkdown` + visión nativa resuelven el caso gratis y dentro de nuestro perímetro ZDR. |
| **Usar solo `anthropic/claude-haiku-5.5` con *thinking* activado siempre** | ~4x–5x más caro en texto/imagen simple y mayor latencia; reservarlo como fallback (y activar *thinking* solo en notas densas) optimiza costos sin perder calidad. |
| **Integrar APIs directas separadas (OpenAI + Anthropic + DeepSeek)** | Múltiples cuentas, facturaciones y clientes HTTP; OpenRouter detrás de AI Gateway unifica todo con 1 clave y enrutamiento ZDR automático sobre 19+ hosts. |

## Consecuencias

### Positivas
- **Economía extraordinaria incluso con visión y PDFs:** Costo marginal ínfimo (~USD \$0.00025/nota) con redundancia real sobre 19+ hosts ZDR de DeepSeek V4.1 Flash.
- **Una sola API key de LLM:** Flexibilidad instantánea para A/B testing o cambios de modelo vía variable de entorno sin reescribir integraciones.
- **Privacidad verificable:** Sin proveedores provisionales, sin entrenamiento y sin fugas de PDFs hacia plugins fuera de ZDR.

### Trade-offs y Mitigaciones
- **Dependencia de OpenRouter como router:** *Mitigación:* Cloudflare AI Gateway + interfaz `ExtractionProvider` permiten apuntar directo a otro proveedor (Workers AI / Anthropic / Fireworks) sin tocar el resto del backend.
- **PDFs escaneados de muchas páginas generan más tokens de visión:** *Mitigación:* tope explícito en MVP (≤ 10 MB, máx. 15 páginas, selección/compresión inteligente) y validación atómica de cuota en servidor antes de procesar.
