import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { type BetterAuthOptions, betterAuth } from 'better-auth/minimal';
import { createDb } from '../../db/client';
import { account, session, user, verification } from '../../db/schema';
import type { AppEnv } from '../../env';

const DEFAULT_API_URL = 'http://localhost:8787';
const DEFAULT_WEB_URL = 'http://localhost:5173';

/**
 * Minimal Google Sign-In scopes for authentication only (ADR-003).
 * Google Calendar scopes are requested on demand via incremental OAuth.
 */
export const GOOGLE_AUTH_SCOPES = ['openid', 'email', 'profile'] as const;

export function createAuth(env: AppEnv) {
  const baseURL = env.API_URL?.trim() || DEFAULT_API_URL;
  const webURL = env.WEB_URL?.trim() || DEFAULT_WEB_URL;
  const appEnv = env.APP_ENV?.trim() || 'development';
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
    secret: env.BETTER_AUTH_SECRET,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins: [webURL],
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
        ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'],
      },
    },
  });
}

export type CedarAuth = ReturnType<typeof createAuth>;
