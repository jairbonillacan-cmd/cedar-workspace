import { createApp } from './app';
import type { AppEnv } from './env';
import {
  HSTS_HEADER_VALUE,
  PERMISSIONS_POLICY_VALUE,
  SPA_CONTENT_SECURITY_POLICY,
} from './middleware/security';
import { cleanupExpiredPendingAttachments } from './modules/attachments/service';
import { createCalendarConnectionsService } from './modules/calendar';
import { sweepStaleCreditReservations } from './modules/credits/service';
import { reconcileDueNotificationJobs } from './modules/notifications';

export { UserHubDO } from './do/user-hub';

const app = createApp();

export type AppType = typeof app;

function isApiOrHealthPath(pathname: string): boolean {
  return (
    pathname === '/health' ||
    pathname === '/api' ||
    pathname.startsWith('/api/') ||
    pathname === '/v1' ||
    pathname.startsWith('/v1/')
  );
}

function applySpaSecurityHeaders(
  response: Response,
  requestUrl: string,
  pathname: string,
): Response {
  const headers = new Headers(response.headers);
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!headers.has('X-Frame-Options')) {
    headers.set('X-Frame-Options', 'DENY');
  }
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!headers.has('Permissions-Policy')) {
    headers.set('Permissions-Policy', PERMISSIONS_POLICY_VALUE);
  }
  if (!headers.has('Cross-Origin-Opener-Policy')) {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin-allow-popups');
  }
  if (!headers.has('Cross-Origin-Resource-Policy')) {
    headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  }
  if (!headers.has('Content-Security-Policy')) {
    headers.set('Content-Security-Policy', SPA_CONTENT_SECURITY_POLICY);
  }
  if (requestUrl.startsWith('https://') && !headers.has('Strict-Transport-Security')) {
    headers.set('Strict-Transport-Security', HSTS_HEADER_VALUE);
  }
  if (pathname.startsWith('/assets/')) {
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
  } else if (
    pathname === '/' ||
    pathname === '/index.html' ||
    pathname === '/sw.js' ||
    pathname === '/sw-push.js' ||
    pathname === '/registerSW.js' ||
    pathname === '/theme-init.js' ||
    !pathname.includes('.')
  ) {
    headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
  }

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function serveSingleOriginAsset(request: Request, assets: Fetcher): Promise<Response> {
  const { pathname } = new URL(request.url);
  const response = await assets.fetch(request);
  if (response.status !== 404) {
    return applySpaSecurityHeaders(response, request.url, pathname);
  }

  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('text/html') || !pathname.includes('.')) {
    const indexUrl = new URL('/index.html', request.url);
    const indexResponse = await assets.fetch(
      new Request(indexUrl.toString(), { method: 'GET', headers: request.headers }),
    );
    return applySpaSecurityHeaders(indexResponse, request.url, '/index.html');
  }

  return applySpaSecurityHeaders(response, request.url, pathname);
}

export default {
  async fetch(request: Request, env: AppEnv, ctx: ExecutionContext): Promise<Response> {
    if (env.ASSETS !== undefined && (request.method === 'GET' || request.method === 'HEAD')) {
      const { pathname } = new URL(request.url);
      if (!isApiOrHealthPath(pathname)) {
        return serveSingleOriginAsset(request, env.ASSETS);
      }
    }
    return app.fetch(request, env, ctx);
  },

  async scheduled(
    controller: ScheduledController,
    env: AppEnv,
    ctx: ExecutionContext,
  ): Promise<void> {
    const now = new Date(controller.scheduledTime || Date.now());
    const work = Promise.allSettled([
      reconcileDueNotificationJobs(env, now),
      env.TOKEN_ENCRYPTION_KEY?.trim() && env.GOOGLE_CLIENT_ID?.trim()
        ? createCalendarConnectionsService({
            d1: env.DB,
            env,
            now: () => now,
          }).renewExpiringWatchChannels()
        : Promise.resolve({ checked: 0, renewed: 0, failed: 0 }),
      cleanupExpiredPendingAttachments({
        d1: env.DB,
        mediaBucket: env.MEDIA_BUCKET,
        now,
      }),
      sweepStaleCreditReservations({
        d1: env.DB,
        now,
      }),
    ]).then(([notificationsResult, watchResult, pendingAttachmentsResult, staleCreditsResult]) => {
      console.info(
        JSON.stringify({
          level: 'info',
          event: 'cron.scheduled_reconcile',
          cron: controller.cron,
          notifications:
            notificationsResult.status === 'fulfilled'
              ? notificationsResult.value
              : {
                  error:
                    notificationsResult.reason instanceof Error
                      ? notificationsResult.reason.name
                      : 'Error',
                },
          calendarWatch:
            watchResult.status === 'fulfilled'
              ? watchResult.value
              : { error: watchResult.reason instanceof Error ? watchResult.reason.name : 'Error' },
          pendingAttachments:
            pendingAttachmentsResult.status === 'fulfilled'
              ? pendingAttachmentsResult.value
              : {
                  error:
                    pendingAttachmentsResult.reason instanceof Error
                      ? pendingAttachmentsResult.reason.name
                      : 'Error',
                },
          staleCreditReservations:
            staleCreditsResult.status === 'fulfilled'
              ? staleCreditsResult.value
              : {
                  error:
                    staleCreditsResult.reason instanceof Error
                      ? staleCreditsResult.reason.name
                      : 'Error',
                },
        }),
      );
    });

    ctx.waitUntil(work);
    await work;
  },
} satisfies ExportedHandler<AppEnv>;
