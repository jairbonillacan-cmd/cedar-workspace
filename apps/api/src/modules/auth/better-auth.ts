import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal';
import { createDb } from '../../db/client';
import { account, session, user, verification } from '../../db/schema';
import type { AppEnv } from '../../env';
import { parseAllowedOrigins, resolveAppEnv } from '../../middleware/security';

const DEFAULT_API_URL = 'http://localhost:8787';

export const MIN_AUTH_SECRET_LENGTH = 32;
export const BETTER_AUTH_PUBLIC_DEFAULT_SECRET = 'better-auth-secret-12345678901234567890';

/**
 * Minimal Google Sign-In scopes for authentication only (ADR-003).
 * Google Calendar scopes are requested on demand via incremental OAuth.
 */
export const GOOGLE_AUTH_SCOPES = ['openid', 'email', 'profile'] as const;

export function createAuth(env: AppEnv) {
  const secret = env.BETTER_AUTH_SECRET?.trim() ?? '';
  if (secret.length < MIN_AUTH_SECRET_LENGTH || secret === BETTER_AUTH_PUBLIC_DEFAULT_SECRET) {
    throw new Error(
      `BETTER_AUTH_SECRET must be configured with a non-default secret of at least ${MIN_AUTH_SECRET_LENGTH} characters`,
    );
  }

  const baseURL = env.API_URL?.trim() || DEFAULT_API_URL;
  const appEnv = resolveAppEnv(env.APP_ENV);
  const trustedOrigins = Array.from(parseAllowedOrigins(env.WEB_URL, appEnv));
  const isSecureOrigin = baseURL.startsWith('https://');

  const googleClientId = env.GOOGLE_CLIENT_ID?.trim();
  const googleClientSecret = env.GOOGLE_CLIENT_SECRET?.trim();

  const socialProviders: BetterAuthOptions['socialProviders'] =
    googleClientId && googleClientSecret
      ? {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
            scope: [...GOOGLE_AUTH_SCOPES],
            disableDefaultScope: true,
            includeGrantedScopes: false,
          },
        }
      : undefined;

  return betterAuth({
    appName: 'Cedar',
    secret,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins,
    database: drizzleAdapter(createDb(env.DB), {
      provider: 'sqlite',
      schema: {
        user,
        session,
        account,
        verification,
      },
    }),
    emailAndPassword: {
      enabled: true,
      requireEmailVerification: false,
      revokeSessionsOnPasswordReset: true,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user: targetUser, url }) => {
        if (appEnv === 'development') {
          console.info(
            JSON.stringify({
              event: 'auth.email_verification.dev_link',
              userId: targetUser.id,
              verificationUrl: url,
            }),
          );
        }
      },
    },
    socialProviders,
    rateLimit: {
      enabled: false,
    },
    telemetry: {
      enabled: false,
    },
    advanced: {
      cookiePrefix: 'cedar',
      useSecureCookies: isSecureOrigin,
      defaultCookieAttributes: {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureOrigin,
        path: '/',
      },
      ipAddress: {
        ipAddressHeaders:
          appEnv === 'development' ? ['cf-connecting-ip', 'x-forwarded-for'] : ['cf-connecting-ip'],
      },
    },
  });
}

export type CedarAuth = ReturnType<typeof createAuth>;
