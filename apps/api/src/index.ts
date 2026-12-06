import { createApp } from './app';
import type { AppEnv } from './env';

export { API_SERVICE_NAME, createApp, type CreateAppOptions } from './app';
export { UserHubDO } from './do/user-hub';

const app = createApp();

export type AppType = typeof app;

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<AppEnv>;
