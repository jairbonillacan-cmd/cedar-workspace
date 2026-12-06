# ADR-003: Autenticación con BetterAuth y motor de cuotas server-side

- **Estado:** Aceptado
- **Fecha:** 2026-12-06

## Contexto

Al haber elegido una arquitectura **100% Cloudflare (Workers + D1)** y una **beta gratuita controlada** preparada para monetización **Freemium Pro en Fase 2**, necesitamos:
1. Autenticación segura sin pagar tarifas por usuario activo mensual (MAU) que penalicen el crecimiento de una app freemium.
2. Soporte en Fase 1 para **Email + contraseña** (con verificación de correo) y **Google OAuth**, dejando el modelo listo para **Sign in with Apple** (obligatorio en iOS App Store en Fase 3 si se ofrece login social).
3. Un **motor de cuotas y medición de consumo (*usage ledger*) estrictamente en servidor**, imposible de manipular desde el navegador o clientes locales, que proteja contra abuso de IA/STT y permita conectar Stripe / compras in-app en Fase 2 sin rehacer el esquema.

## Decisión

### 1. Autenticación: BetterAuth corriendo en Cloudflare Workers sobre D1 (Drizzle)
- Utilizar **BetterAuth** integrado en `apps/api` (Hono) con su adaptador de **Drizzle ORM para D1**.
- **Proveedores Fase 1:**
  - Email + contraseña (verificación obligatoria mediante Cloudflare Email Service antes de habilitar cuotas de IA).
  - Google OAuth (separando claramente los scopes mínimos de autenticación de los scopes opcionales de Google Calendar, que se solicitan bajo demanda con *incremental authorization*).
- **Preparación Fase 3:** Esquema de cuentas externas listo para añadir **Sign in with Apple** y tokens de sesión Bearer/Refresh para clientes móviles Expo y escritorio Tauri (donde las cookies cross-site no aplican igual que en web).
- **Anti-abuso:** Validación de token de **Cloudflare Turnstile** en endpoints de registro, login y recuperación de contraseña + Rate Limiting por IP.

### 2. Motor de Planes, Entitlements y Créditos Unificados Server-Side
Toda regla de acceso y consumo de **Créditos IA** vive en D1 y se verifica estrictamente en middleware/servicios del Worker (cero conteo de créditos en cliente):

```text
plan_definitions (code: 'beta_free' | 'pro', monthly_credits, max_storage_mb, max_calendars, max_voice_seconds_per_note)
user_subscriptions (user_id, plan_code, status, current_period_start, current_period_end, external_provider, external_customer_id)
credit_balances (user_id, period_ym, monthly_allowance, monthly_used, topup_balance, storage_bytes_used, updated_at)
credit_ledger (id, user_id, action_type, credits_delta, input_tokens, output_tokens, voice_seconds, model_id, estimated_cost_usd, note_id, status, created_at)
```

- **Pesos configurables por acción:** Nota de texto / reconciliación = `1` crédito; Voz = `1` crédito/min (redondeado arriba); Imagen visión = `2` créditos; PDF digital = `1` crédito; PDF escaneado = `2` créditos cada 5 páginas. El consumo primero descuenta de `monthly_allowance - monthly_used` y luego de `topup_balance` (preparado para paquetes recargables sin vencimiento en v1.2).
- **Reserva atómica antes de ejecutar IA:** Antes de encolar transcripción, conversión PDF o extracción LLM, el Worker ejecuta una actualización condicional atómica en D1 comprobando `(monthly_allowance - monthly_used) + topup_balance >= required_credits` y registra un asiento `reserved` en `credit_ledger` para impedir condiciones de carrera.
- **Reembolso automático en fallo técnico:** Si el proveedor externo falla de manera definitiva tras reintentos sin entregar resultado al usuario, el Worker inserta un asiento compensatorio (`refund`) en `credit_ledger` y devuelve los créditos a `credit_balances`.
- **Degradación elegante (sin pérdida de datos):** Al agotar créditos:
  - El usuario **sigue pudiendo crear, editar, leer y buscar** sus notas de texto y gestionar manualmente sus tareas/calendario (0 créditos).
  - Los endpoints de procesamiento IA/voz/visión responden `402 Payment Required` / `429 Quota Exceeded` con código estructurado (`INSUFFICIENT_CREDITS` / `STORAGE_QUOTA_EXCEEDED`) para mostrar el estado claro en `CreditMeter` y la futura opción de upgrade o recarga.

### 3. Seguridad criptográfica
- Generación de IDs y tokens con Web Crypto API (`crypto.randomUUID()`, `crypto.getRandomValues()`), nunca `Math.random()`.
- Comparación en tiempo constante para secretos/firmas HMAC de webhooks usando Web Crypto (`crypto.subtle.timingSafeEqual`).
- Cifrado a nivel aplicación (**AES-256-GCM** con llave maestra rotada vía Wrangler Secret) para `access_token` y `refresh_token` de integraciones externas (Google Calendar) almacenados en D1.

## Alternativas Consideradas

| Alternativa | Motivo de descarte |
| :--- | :--- |
| **Clerk / Auth0** | Excelente DX, pero sus costos escalan por MAU a partir de cierto umbral, lo cual castiga directamente el margen de una app freemium con usuarios gratuitos. |
| **Auth completamente artesanal desde cero** | Alto riesgo de vulnerabilidades sutiles (session fixation, CSRF, rotación de tokens, flujos OAuth PKCE) y tiempo desperdiciado en solo dev. |
| **Control de cuotas en cliente (LocalStorage/IndexedDB)** | Trivially bypassable por cualquier usuario abriendo DevTools o borrando caché. |

## Consecuencias

### Positivas
- **Cero impuesto por MAU:** Los usuarios gratuitos de la beta o del futuro tier Free no generan costo fijo por autenticación.
- **Monetización lista para enchufar:** En Fase 2 solo se añade el webhook de Stripe que actualiza `user_subscriptions.plan_code = 'pro'`; toda la lógica de límites ya opera desde el día 1.
- **Separación de scopes de Google:** Los usuarios que solo quieren probar la app con Google Sign-In no enfrentan pantallas intimidantes pidiendo permisos de calendario hasta que decidan vincularlo explícitamente.

### Trade-offs y Mitigaciones
- **Responsabilidad sobre seguridad de sesiones:** BetterAuth exige mantener la librería actualizada y configurar correctamente cookies `HttpOnly`, `Secure`, `SameSite=Lax` y CORS estricto. *Mitigación:* suite de pruebas automatizadas de autenticación, autorización de pertenencia (`user_id` en toda consulta) y cuotas en CI.
