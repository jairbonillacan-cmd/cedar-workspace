import type { AppEnv } from './env';

export const API_SERVICE_NAME = '@cedar/api';

export { UserHubDO } from './do/user-hub';

export default {
  async fetch(request: Request, env: AppEnv, _ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health' || url.pathname === '/v1/health') {
      return new Response(
        JSON.stringify({
          ok: true,
          service: API_SERVICE_NAME,
          env: env.APP_ENV ?? 'development',
        }),
        {
          status: 200,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        },
      );
    }

    return new Response(
      JSON.stringify({
        error: {
          code: 'NOT_FOUND',
          message: 'Route not found',
        },
      }),
      {
        status: 404,
        headers: { 'content-type': 'application/json; charset=utf-8' },
      },
    );
  },
} satisfies ExportedHandler<AppEnv>;
