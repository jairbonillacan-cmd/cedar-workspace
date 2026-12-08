type RuntimeVarKeys = 'APP_ENV' | 'AI_PRIMARY_MODEL' | 'AI_FALLBACK_MODEL' | 'API_URL' | 'WEB_URL';

export interface AppRuntimeVars {
  APP_ENV?: string;
  AI_PRIMARY_MODEL?: string;
  AI_FALLBACK_MODEL?: string;
  AI_GATEWAY_URL?: string;
  API_URL?: string;
  WEB_URL?: string;
  EMAIL_FROM?: string;
}

export interface AppOptionalBindings {
  /** Optional Workers AI binding (enabled in production / remote mode for Whisper STT & PDF toMarkdown). */
  AI?: Ai;
  /** Optional Cloudflare Workers Static Assets binding for single-origin PWA + API deployment. */
  ASSETS?: Fetcher;
}

export interface AppSecrets {
  BETTER_AUTH_SECRET?: string;
  TOKEN_ENCRYPTION_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  OPENROUTER_API_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

/**
 * Runtime Worker environment combining Wrangler-generated bindings (`Env`)
 * with widened runtime vars, optional production bindings, and typed optional secrets.
 */
export type AppEnv = Omit<Env, RuntimeVarKeys> & AppRuntimeVars & AppOptionalBindings & AppSecrets;

export interface AppVariables {
  requestId: string;
  userId?: string;
  userEmail?: string;
  sessionId?: string;
  sessionExpiresAt?: string;
}

export interface AppContextEnv {
  Bindings: AppEnv;
  Variables: AppVariables;
}
