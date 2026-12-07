# Despliegue en Cloudflare Workers (Single-Origin)

Esta guía documenta cómo desplegar Cedar en producción usando un único dominio (`https://app.example.com`) mediante **Cloudflare Workers + Static Assets**.

> Todos los dominios, nombres de recursos e identificadores en este documento son placeholders genéricos. Nunca subas dominios reales, cuentas, UUIDs reales ni secretos al repositorio público.

---

## Arquitectura Single-Origin

Un solo Cloudflare Worker sirve tanto la PWA (`apps/web/dist`) como la API, autenticación, WebSockets, Cron Triggers y Workers AI bajo el mismo origen (`https://app.example.com`):

- **PWA / Static Assets (`/*`)**: servidos desde `../web/dist` a través del binding `ASSETS`, con fallback SPA a `/index.html`, Service Worker de Workbox (`/sw.js`) y manejador Web Push (`/sw-push.js`).
- **Salud (`/health`)**: verificado por el Worker (`run_worker_first`).
- **Autenticación y webhooks (`/api/*`)**: BetterAuth (`/api/auth/*`) y callbacks/webhooks de Google Calendar (`/api/calendar/*`).
- **API de dominio y Sync (`/v1/*`, `/v1/sync/ws`)**: rutas autenticadas + upgrade WebSocket al Durable Object `UserHubDO`.
- **Workers AI (`AI`)**: transcripción de audio y utilidades de procesamiento de archivos.
- **Cron Triggers**:
  - `*/30 * * * *` — reconciliación de notificaciones pendientes y canales de Google Calendar próximos a expirar.
  - `0 3 * * *` — reconciliación diaria de mantenimiento.
- **Observabilidad**: logs estructurados e invocaciones (`observability.logs.enabled = true`) y trazas (`observability.traces.enabled = true`).

### Por qué Single-Origin

En producción (`import.meta.env.PROD === true` con `VITE_API_URL=""` o `VITE_API_URL=same-origin`), el cliente web resuelve `apiUrl` como `""` y realiza peticiones relativas (`/api/auth/*`, `/v1/*`) y WebSockets al mismo host (`wss://app.example.com/v1/sync/ws`). Esto permite cookies de sesión `HttpOnly; Secure; SameSite=Lax` sin bloqueos de cookies de terceros en Safari ni iOS PWA.

---

## Prerrequisitos

1. Cuenta de Cloudflare con tu dominio agregado a la zona DNS (para Custom Domain) y `YOUR_ACCOUNT_ID` disponible si usas API tokens.
2. Node.js >= 22 y `pnpm` instalados en el repositorio.
3. Sesión autenticada de Wrangler:

```bash
pnpm --filter @cedar/api exec wrangler login
pnpm --filter @cedar/api exec wrangler whoami
```

---

## Paso 1: Crear recursos en Cloudflare (D1 y R2)

Crea la base de datos D1 y el bucket R2 para adjuntos (ajusta los nombres si lo deseas):

```bash
pnpm --filter @cedar/api exec wrangler d1 create cedar-db
pnpm --filter @cedar/api exec wrangler r2 bucket create cedar-media
```

Guarda el `database_id` (UUID) devuelto por `wrangler d1 create cedar-db`.

---

## Paso 2: Preparar secretos de producción (`apps/api/.dev.vars.production`)

Crea el archivo gitignored `apps/api/.dev.vars.production` con los secretos del Worker (nunca lo añadas a Git):

```dotenv
# Proveedor IA (OpenRouter con Zero Data Retention)
OPENROUTER_API_KEY=<OPENROUTER_API_KEY>

# Autenticación y cifrado de tokens (mínimo 32 caracteres aleatorios distintos)
BETTER_AUTH_SECRET=<BETTER_AUTH_SECRET_32_PLUS_CHARS>
TOKEN_ENCRYPTION_KEY=<TOKEN_ENCRYPTION_KEY_32_PLUS_CHARS>

# Google OAuth (Sign-In + Google Calendar incremental)
GOOGLE_CLIENT_ID=<GOOGLE_CLIENT_ID>
GOOGLE_CLIENT_SECRET=<GOOGLE_CLIENT_SECRET>

# Cloudflare Turnstile (Secret Key del widget de producción)
TURNSTILE_SECRET_KEY=<TURNSTILE_SECRET_KEY>

# Web Push VAPID (par P-256)
VAPID_PUBLIC_KEY=<VAPID_PUBLIC_KEY>
VAPID_PRIVATE_KEY=<VAPID_PRIVATE_KEY>
VAPID_SUBJECT=mailto:notifications@example.com
```

> Puedes generar secretos seguros de 32 bytes con:
> `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"`
> y un par VAPID P-256 con `pnpm env:setup` en local o reutilizando `generateVapidKeyPair()` de `scripts/setup-local-env.mjs`.

Opcionalmente, si prefieres guardar las variables públicas del frontend fuera del shell, crea el archivo gitignored `apps/web/.env.production.local`:

```dotenv
VITE_APP_NAME=Cedar
VITE_APP_SHORT_NAME=Cedar
VITE_API_URL=same-origin
VITE_TURNSTILE_SITE_KEY=<TURNSTILE_SITE_KEY>
VITE_VAPID_PUBLIC_KEY=<VAPID_PUBLIC_KEY>
```

---

## Paso 3: Configurar Google OAuth (Login + Google Calendar incremental)

En Google Cloud Console → **APIs & Services → Credentials → OAuth 2.0 Client ID (Web application)**:

1. **Authorized JavaScript origins**:
   - `https://app.example.com`
2. **Authorized redirect URIs** (ambas son obligatorias si activas login con Google y sincronización de calendario):
   - Login con BetterAuth: `https://app.example.com/api/auth/callback/google`
   - Conexión incremental de Google Calendar: `https://app.example.com/api/calendar/google/callback`
3. **Webhook de Google Calendar**:
   - El backend registra automáticamente `https://app.example.com/api/calendar/webhooks/google-calendar` al crear canales watch y valida `X-Goog-Channel-Id` y `X-Goog-Channel-Token`.

---

## Paso 4: Configurar Cloudflare Turnstile

1. En Cloudflare Dashboard → **Turnstile**, crea (o edita) tu widget y añade el hostname:
   - `app.example.com`
2. Coloca la **Site Key** en `VITE_TURNSTILE_SITE_KEY` (variable de entorno o `apps/web/.env.production.local`).
3. Coloca la **Secret Key** en `TURNSTILE_SECRET_KEY` dentro de `apps/api/.dev.vars.production`.

---

## Paso 5: Validar y desplegar con `scripts/deploy-cloudflare.mjs`

El script `scripts/deploy-cloudflare.mjs` genera dinámicamente el archivo gitignored `apps/api/wrangler.deploy.jsonc` y ejecuta el flujo completo:

1. `node scripts/privacy-guard.mjs` (verifica 0 fugas de privacidad).
2. Compila `apps/web` con `VITE_API_URL=""` (same-origin) y el branding configurado.
3. Aplica migraciones remotas de D1 (`wrangler d1 migrations apply <db> --remote --config wrangler.deploy.jsonc`).
4. Opcionalmente sincroniza `apps/api/.dev.vars.production` con `wrangler secret bulk` (`--sync-secrets`).
5. Despliega el Worker + Static Assets (`wrangler deploy --config wrangler.deploy.jsonc`).

### 5.1 Prueba en seco (`--dry-run`)

Valida toda la configuración e imprime el plan sin escribir archivos ni ejecutar Wrangler:

```bash
CF_WORKER_NAME=cedar-api \
CF_CUSTOM_DOMAIN=app.example.com \
CF_D1_DATABASE_NAME=cedar-db \
CF_D1_DATABASE_ID=11111111-1111-4111-8111-111111111111 \
CF_R2_BUCKET_NAME=cedar-media \
VITE_APP_NAME=Cedar \
VITE_TURNSTILE_SITE_KEY=<TURNSTILE_SITE_KEY> \
VITE_VAPID_PUBLIC_KEY=<VAPID_PUBLIC_KEY> \
node scripts/deploy-cloudflare.mjs --dry-run
```

En PowerShell:

```powershell
$env:CF_WORKER_NAME = 'cedar-api'
$env:CF_CUSTOM_DOMAIN = 'app.example.com'
$env:CF_D1_DATABASE_NAME = 'cedar-db'
$env:CF_D1_DATABASE_ID = '11111111-1111-4111-8111-111111111111'
$env:CF_R2_BUCKET_NAME = 'cedar-media'
$env:VITE_APP_NAME = 'Cedar'
node scripts/deploy-cloudflare.mjs --dry-run
```

### 5.2 Primer despliegue y sincronización de secretos

Si el Worker aún no existe en tu cuenta de Cloudflare, haz primero el despliegue inicial (que crea el Worker y aplica las migraciones D1) y luego sube los secretos:

```bash
# 1) Crear el Worker, aplicar migraciones D1 y desplegar PWA + API
node scripts/deploy-cloudflare.mjs

# 2) Subir secretos desde apps/api/.dev.vars.production y desplegar
node scripts/deploy-cloudflare.mjs --skip-migrations --sync-secrets
```

En despliegues posteriores puedes ejecutar directamente:

```bash
node scripts/deploy-cloudflare.mjs
```

> Una vez creado `apps/api/wrangler.deploy.jsonc` (ignorado por Git), los despliegues posteriores pueden reutilizar automáticamente los valores de `CF_WORKER_NAME`, `CF_CUSTOM_DOMAIN`, `CF_D1_DATABASE_NAME`, `CF_D1_DATABASE_ID`, `CF_R2_BUCKET_NAME` y `AI_*` desde ese archivo si no se sobrescriben por variables de entorno.

### Flags disponibles

| Flag | Descripción |
| --- | --- |
| `--dry-run` | Valida variables y muestra el plan exacto sin modificar archivos ni ejecutar Wrangler |
| `--skip-migrations` | Omite `wrangler d1 migrations apply --remote` |
| `--sync-secrets` | Ejecuta `wrangler secret bulk .dev.vars.production --config wrangler.deploy.jsonc` |

---

## Paso 6: Verificación post-despliegue

1. **Health check**:
   ```bash
   curl -fsS https://app.example.com/health
   ```
   Debe devolver HTTP `200` con `{"status":"ok","service":"cedar-api",...}`.
2. **PWA y Web Push Service Worker**:
   - Abre `https://app.example.com`, verifica en DevTools → Application → Service Workers que `/sw.js` está activo y carga `/sw-push.js`.
   - Comprueba que navegar directamente a `https://app.example.com/notes` o `https://app.example.com/settings` sirve la aplicación sin `404`.
3. **Cookies same-origin y Sync en tiempo real**:
   - Inicia sesión y verifica que las cookies `cedar.*` usan `HttpOnly`, `Secure` y `SameSite=Lax`.
   - Comprueba en la pestaña Network que la conexión `wss://app.example.com/v1/sync/ws` responde `101 Switching Protocols`.
4. **Observabilidad y Cron Triggers**:
   - En Cloudflare Dashboard → Workers → `cedar-api`, verifica que **Logs**, **Traces** y los dos **Cron Triggers** (`*/30 * * * *`, `0 3 * * *`) aparecen activos.
