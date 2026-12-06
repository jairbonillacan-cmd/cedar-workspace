type RuntimeVarKeys = 'APP_ENV' | 'AI_PRIMARY_MODEL' | 'AI_FALLBACK_MODEL' | 'API_URL' | 'WEB_URL';

export interface AppRuntimeVars {
  APP_ENV?: string;
  AI_PRIMARY_MODEL?: string;
  AI_FALLBACK_MODEL?: string;
  API_URL?: string;
  WEB_URL?: string;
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
 * with widened runtime vars and typed optional secrets.
 */
export type AppEnv = Omit<Env, RuntimeVarKeys> & AppRuntimeVars & AppSecrets;

export interface AppVariables {
  requestId: string;
  userId?: string;
  userEmail?: string;
  sessionId?: string;
}

export interface AppContextEnv {
  Bindings: AppEnv;
  Variables: AppVariables;
}
