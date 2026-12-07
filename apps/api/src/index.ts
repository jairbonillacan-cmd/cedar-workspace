import { createApp } from './app';
import type { AppEnv } from './env';
import { createCalendarConnectionsService } from './modules/calendar';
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

async function serveSingleOriginAsset(request: Request, assets: Fetcher): Promise<Response> {
  const response = await assets.fetch(request);
  if (response.status !== 404) {
    return response;
  }

  const accept = request.headers.get('accept') ?? '';
  if (accept.includes('text/html') || !new URL(request.url).pathname.includes('.')) {
    const indexUrl = new URL('/index.html', request.url);
    return assets.fetch(
      new Request(indexUrl.toString(), { method: 'GET', headers: request.headers }),
    );
  }

  return response;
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
    ]).then(([notificationsResult, watchResult]) => {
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
        }),
      );
    });

    ctx.waitUntil(work);
    await work;
  },
} satisfies ExportedHandler<AppEnv>;
