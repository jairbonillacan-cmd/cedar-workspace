# ADR-008: Organización sin carpetas y búsqueda híbrida (D1 FTS5 + Vectorize + RRF)

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Cedar sigue una filosofía **sin carpetas rígidas** para eliminar toda fricción al capturar ideas. Sin embargo, cuando un usuario acumula cientos o miles de notas y transcripciones de voz, necesita recuperar cualquier recuerdo en menos de un segundo, tanto si recuerda una palabra exacta (*"factura SAT"*, *"Dr. Morales"*) como si recuerda solo la idea general (*"qué tenía que revisar del coche"* cuando la nota decía *"cotizar seguro y cambio de llantas"*).

Al operar 100% sobre Cloudflare, las búsquedas léxicas y vectoriales residen en dos servicios distintos (**D1** y **Vectorize**), por lo que debemos diseñar una fusión de resultados rápida, precisa en español y con **aislamiento estricto por usuario (*multi-tenant isolation*)**.

## Decisión

### 1. Auto-etiquetado Normalizado sin Carpetas
- Cada nota procesada recibe entre **1 y 3 etiquetas cortas** generadas por la IA (editable libremente por el usuario).
- **Prevención de explosión de etiquetas:**
  - Al invocar al LLM, se inyecta la lista de hasta las **30 etiquetas más usadas del usuario** para incentivar reutilización en lugar de inventar sinónimos redundantes.
  - Todas las etiquetas se normalizan a un `slug` canónico en minúsculas sin tildes (`Trabajo` y `trabajo` → `trabajo`), manteniendo el nombre legible elegido por el usuario.
  - Si una nota se guarda con el toggle de IA apagado, el usuario puede asignar etiquetas manuales o habilitar auto-etiquetado ligero opcional.

### 2. Búsqueda Híbrida (Léxica + Semántica) en Paralelo

Ante una consulta `GET /v1/search?q=<query>&tag=<optional>&type=<all|notes|tasks>`, el Worker ejecuta **dos ramas en paralelo**:

1. **Rama Léxica — SQLite FTS5 en Cloudflare D1:**
   - Tabla virtual `search_fts` sincronizada por triggers/transacciones sobre `notes` (título, contenido, transcripción, etiquetas) y `tasks` (título, descripción).
   - Tokenizer configurado con `unicode61 remove_diacritics 2` para que búsquedas en español sin tilde encuentren palabras acentuadas (`medico` ↔ `médico`, `telefono` ↔ `teléfono`).
   - Devuelve los **Top 25** candidatos ordenados por `bm25()` + fragmento resaltado (`snippet()`).
2. **Rama Semántica — Cloudflare Workers AI (`@cf/baai/bge-m3`) + Cloudflare Vectorize:**
   - Solo se ejecuta si la consulta tiene ≥ 3 caracteres (evitando latencia innecesaria en búsquedas de 1–2 letras).
   - Genera el embedding de la consulta con `@cf/baai/bge-m3` (1024 dimensiones, multilingüe con excelente rendimiento en español e inglés).
   - Consulta Vectorize filtrando obligatoriamente por metadato `filter: { user_id }` para recuperar los **Top 25** candidatos por similitud de coseno (descartando similitudes por debajo de un umbral mínimo configurable, ej. `< 0.45`).

### 3. Fusión de Ranking con Reciprocal Rank Fusion (RRF)
Combinar puntajes crudos de BM25 y similitud de coseno suele ser frágil porque sus escalas no son comparables. Se utiliza **Reciprocal Rank Fusion (RRF)** en el Worker:

$$\text{RRF}(d) = \frac{w_{\text{lex}}}{k + \text{rank}_{\text{FTS5}}(d)} + \frac{w_{\text{sem}}}{k + \text{rank}_{\text{Vectorize}}(d)}$$

- Parámetros iniciales: $k = 60$, $w_{\text{lex}} = 1.0$, $w_{\text{sem}} = 1.0$ (ajustables tras pruebas con consultas reales en español).
- Los documentos que aparecen en **ambas** listas suben naturalmente a las primeras posiciones.
- Para consultas puramente numéricas o muy cortas (ej. un número de referencia o código), se prioriza la rama léxica sin esperar embeddings.

### 4. Indexación Asíncrona y Aislamiento de Seguridad
- **Indexación desacoplada:** Cada creación/edición de nota actualiza `search_fts` sincrónicamente en la misma transacción D1 (búsqueda exacta disponible al instante en < 50 ms) y encola la generación/actualización del embedding en Cloudflare Queues (disponible semánticamente en ~1–2 s).
- **Doble barrera de aislamiento por usuario (Defense in Depth):**
  1. El índice de Vectorize siempre aplica `filter: { user_id }`.
  2. El Worker **siempre** hidrata los `entity_id` devueltos desde D1 con `WHERE id IN (...) AND user_id = ?`, garantizando que es arquitectónicamente imposible filtrar una nota de otro usuario aunque fallara un filtro de metadatos en el índice vectorial.
- **Búsqueda offline local:** Cuando no hay conexión, la app realiza búsqueda léxica instantánea sobre la caché local (IndexedDB en Web / SQLite FTS5 en Tauri y Expo), indicando discretamente que los resultados semánticos requieren conexión.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Solo búsqueda léxica (FTS5)** | Falla cuando el usuario busca por concepto o sinónimo (*"regalo cumpleaños"* vs *"comprar reloj para mamá"*). |
| **Solo búsqueda vectorial (Vectorize)** | Débil para coincidencias exactas de nombres propios, teléfonos, códigos cortos o palabras clave puntuales. |
| **Servicio externo dedicado (Algolia / Typesense / Pinecone)** | Costo mensual adicional, mayor latencia de red fuera de Cloudflare y otra fuente de datos que sincronizar y purgar al borrar cuentas. |

## Consecuencias

### Positivas
- **Experiencia de "segundo cerebro" instantánea:** Encuentra tanto palabras literales (disponible en 0 ms tras guardar vía FTS5) como recuerdos vagos en español natural.
- **Costo prácticamente marginal:** FTS5 corre incluido en D1; `bge-m3` y Vectorize operan dentro de la plataforma Cloudflare por fracciones de centavo.
- **Seguridad verificable:** Doble validación de `user_id` entre Vectorize y D1.

### Trade-offs y Mitigaciones
- **Notas muy largas (> 1,500 caracteres) pueden diluir el embedding único:** *Mitigación:* para notas extensas (ej. transcripciones de 4–5 minutos), dividir en bloques solapados (*chunking* de ~400 palabras) referenciando al mismo `note_id`, y deduplicar por `note_id` tomando el mejor rango antes de aplicar RRF.
- **Sincronización D1 ↔ Vectorize ante borrados:** *Mitigación:* al eliminar una nota, emitir evento de borrado de todos sus `chunk_id` en Vectorize con reintento en Queue y verificación en DLQ; además, la hidratación obligatoria desde D1 oculta instantáneamente cualquier nota borrada incluso antes de que termine el borrado asíncrono del vector.
