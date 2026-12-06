# ADR-005: Pipeline asíncrono de voz e IA vía Cloudflare AI Gateway con Zero Data Retention

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

El flujo central de Cedar convierte notas rápidas de **texto o voz (hasta 5 min)** en **transcripciones editables, etiquetas, tareas, eventos de calendario y recordatorios "En mente"**, manteniendo:
1. **Costo unitario ultra-bajo** (objetivo < USD \$0.06 por usuario activo mensual en beta gratuita).
2. **Alta precisión en español natural** (fechas relativas, acentos de Latinoamérica y España, Spanglish).
3. **Privacidad comercial sólida (*Zero Data Retention* — ZDR):** ningún proveedor de IA debe entrenar modelos con las notas personales del usuario ni retener indefinidamente el contenido.
4. **Resiliencia:** no bloquear peticiones HTTP ni perder audios si un proveedor externo sufre latencia o caída temporal.
5. **Desacoplamiento del repositorio público:** mantener los prompts productivos afinados fuera del código público.

## Decisión

Implementar un **pipeline asíncrono en 2 pasos desacoplados** sobre **Cloudflare Workflows / Queues**, con todo el tráfico hacia modelos enrutado mediante **Cloudflare AI Gateway** y abstracciones `STTProvider` / `ExtractionProvider` / `EmbeddingProvider`:

### 1. Flujo del Pipeline (Voz y Texto)

```mermaid
flowchart LR
    A["Cliente (Web/PWA)"] -- "1. PUT audio comprimido (<=5 min)" --> B["Cloudflare R2 (URL prefirmada)"]
    A -- "2. POST /v1/notes (ai_enabled=true)" --> C["Worker Hono + D1 (reserva atómica cuota)"]
    C -- "3. Encolar job" --> D["Cloudflare Workflow / Queue"]
    D -- "Paso A (solo voz)" --> E["STT: Workers AI Whisper (fallback Groq ZDR)"]
    E -- "Guardar transcripción editable" --> F["D1"]
    F -- "Paso B (texto o transcripción)" --> G["AI Gateway -> LLM ZDR (JSON Schema + Zod)"]
    G -- "Tarjetas estado 'proposed'" --> F
    F -- "Paso C (paralelo)" --> H["Workers AI bge-m3 -> Vectorize"]
    F -- "Notificar cliente" --> I["UserHubDO (WebSocket SYNC_HINT)"]
```

- **¿Por qué 2 pasos (STT separado de LLM) en vez de audio directo a un LLM multimodal?**
  1. El PRD requiere **transcripción editable** junto al reproductor de audio: al persistir primero el texto transcrito, si el usuario corrige una palabra o pulsa *"Re-analizar con IA"*, solo se vuelve a ejecutar el Paso B (texto → JSON), sin pagar STT dos veces ni re-enviar audio.
  2. Permite combinar el STT más barato/rápido con el LLM más preciso para extracción estructurada de fechas en español.

### 2. Selección de Modelos y Proveedores (v1.0)

| Etapa | Proveedor Principal | Fallback / Alternativa | Privacidad y Costo |
| :--- | :--- | :--- | :--- |
| **STT (Voz → Texto)** | **Cloudflare Workers AI** (`@cf/openai/whisper-large-v3-turbo`) | **Groq** (`whisper-large-v3-turbo` con Zero Data Retention habilitado) | 10,000 neurons/día gratis en Workers AI; ~USD \$0.00045/min en escala. Audio servido en stream desde R2. |
| **LLM (Extracción estructurada)** | Endpoint económico con **ZDR y JSON Schema estricto** vía AI Gateway (ej. **GPT-4.1 Nano / GPT-4o-mini** o **Gemini Flash-Lite** en tier de pago sin entrenamiento, o **DeepSeek Flash** hospedado en proveedor US/EU con política ZDR y `enable_thinking: false`) | Cambio dinámico de modelo vía configuración de AI Gateway sin redesplegar clientes | ~USD \$0.10–\$0.30 / MTok input; costo por nota típica < USD \$0.0005. |
| **Embeddings (Búsqueda semántica)** | **Cloudflare Workers AI** (`@cf/baai/bge-m3`) | Reindexación desacoplada vía Queue | Multilingüe optimizado para español/inglés; corre nativo dentro de Cloudflare a fracciones de centavo. |

### 3. Contrato de Extracción Estructurada y Contexto Temporal
- Toda llamada al LLM incluye en contexto:
  - `current_datetime_iso` + `day_of_week` + `user_timezone` (IANA, ej. `America/Mexico_City`).
  - `user_locale` (`es`, `en`) y preferencias de jornada (ej. mañana/tarde/noche).
  - Resumen compacto de bloques ocupados (*free/busy*) de los próximos 7 días (solo rangos horarios, **nunca** títulos de eventos privados externos innecesarios).
- La respuesta se valida estrictamente contra un **esquema Zod** en `packages/domain`:
  - `suggested_title`, `summary`, `tags[]`, `tasks[]` (con `confidence`), `calendar_events[]` (con `start_iso`, `end_iso`, `conflict_detected`, `suggested_slot`), `in_mind_items[]` (con `suggested_nudge_days`).
- Si el LLM devuelve JSON inválido o fuera de esquema, el Worker realiza **1 reintento automático de reparación** antes de marcar fallo y devolver la cuota reservada.

### 4. Privacidad, Retención y Prompts Desacoplados
- **Zero Data Retention (ZDR):** Prohibido usar tiers gratuitos de proveedores externos que utilicen prompts/audios para entrenamiento de modelos. Solo se permiten proveedores/planes con compromiso contractual/técnico de no entrenamiento ni retención.
- **Prompts productivos fuera del repo público:** El repositorio público contiene únicamente el contrato Zod (`ExtractionOutputSchema`) y un prompt base genérico para desarrollo local. Los prompts optimizados de producción se cargan en tiempo de ejecución desde **Cloudflare KV/Secrets privados** (con caché en memoria por isolate).
- **Borrado en cascada:** Al eliminar una nota o una cuenta, un Workflow de purga elimina: (1) registro y extracciones en D1, (2) archivo de audio en R2, (3) vector en Vectorize y (4) revoca credenciales OAuth si aplica.
- **Logs sanitizados:** Prohibido registrar transcripciones, cuerpo de notas o títulos privados en Workers Logs o métricas de AI Gateway (activar modo sin almacenamiento de payload en AI Gateway para producción o retención nula de contenido sensible).

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Audio directo a LLM multimodal (1 solo paso)** | Más costoso al re-procesar ediciones de transcripción y menor flexibilidad para intercambiar STT y LLM de forma independiente. |
| **API directa de proveedores sin política ZDR o fuera de jurisdicción US/EU** | Riesgo de confianza y cumplimiento para notas personales sensibles (salud, finanzas, citas). |
| **Ejecución síncrona dentro del request HTTP del usuario** | Ralentiza la UI, expone al usuario a timeouts de red y dificulta reintentos limpios. |

## Consecuencias

### Positivas
- **Costos bajo control y observables:** AI Gateway centraliza métricas de costo, latencia, fallback y topes de gasto.
- **Independencia de proveedor:** Cambiar de modelo económico al salir mejores opciones en el mercado toma minutos y cero cambios en clientes.
- **Confianza del usuario:** Privacidad clara, cero entrenamiento con datos personales y transcripción editable sin doble cobro.

### Trade-offs y Mitigaciones
- **Dependencia de calidad en fechas coloquiales complejas en modelos nano/flash:** *Mitigación:* el modo predeterminado *human-in-the-loop* (tarjetas de confirmación en 1 clic) absorbe cualquier ambigüedad antes de tocar el calendario, y se mantendrá una suite de evaluación (*golden dataset* en español con ~50 notas reales en `docs/private/` o CI privado) antes de cambiar de modelo.
