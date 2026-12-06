import { createApp } from './app';
import type { AppEnv } from './env';

export { UserHubDO } from './do/user-hub';

const app = createApp();

export type AppType = typeof app;

export default {
  fetch: app.fetch,
} satisfies ExportedHandler<AppEnv>;
