import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { type Plugin, defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const DEFAULT_APP_NAME = 'Cedar';
const LIGHT_CANVAS_COLOR = '#faf9f7';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createHtmlBrandPlugin(appName: string, appShortName: string): Plugin {
  const safeAppName = escapeHtml(appName);
  const safeShortName = escapeHtml(appShortName);

  return {
    name: 'cedar-html-brand-transform',
    transformIndexHtml: {
      order: 'pre',
      handler(html) {
        return html
          .replaceAll('%VITE_APP_NAME%', safeAppName)
          .replaceAll('%VITE_APP_SHORT_NAME%', safeShortName);
      },
    },
  };
}

function resolveManualChunk(id: string): string | undefined {
  const normalized = id.replaceAll('\\', '/');
  if (!normalized.includes('/node_modules/')) {
    return undefined;
  }

  if (
    normalized.includes('/node_modules/react/') ||
    normalized.includes('/node_modules/react-dom/') ||
    normalized.includes('/node_modules/scheduler/')
  ) {
    return 'vendor-react';
  }

  if (
    normalized.includes('/node_modules/motion/') ||
    normalized.includes('/node_modules/framer-motion/')
  ) {
    return 'vendor-motion';
  }

  if (normalized.includes('/node_modules/lucide-react/')) {
    return 'vendor-icons';
  }

  if (normalized.includes('/node_modules/zod/')) {
    return 'vendor-zod';
  }

  if (
    normalized.includes('/node_modules/@radix-ui/') ||
    normalized.includes('/node_modules/@floating-ui/') ||
    normalized.includes('/node_modules/react-remove-scroll')
  ) {
    return 'vendor-radix';
  }

  if (
    normalized.includes('/node_modules/@tiptap/') ||
    normalized.includes('/node_modules/prosemirror-')
  ) {
    return 'vendor-editor';
  }

  return undefined;
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', 'VITE_');
  const appName = env.VITE_APP_NAME?.trim() || DEFAULT_APP_NAME;
  const appShortName = env.VITE_APP_SHORT_NAME?.trim() || appName;

  return {
    resolve: {
      alias: {
        '@cedar/i18n': fileURLToPath(new URL('../../packages/i18n/src/index.ts', import.meta.url)),
      },
    },
    plugins: [
      react(),
      tailwindcss(),
      createHtmlBrandPlugin(appName, appShortName),
      VitePWA({
        registerType: 'autoUpdate',
        includeManifestIcons: false,
        manifest: {
          name: appName,
          short_name: appShortName,
          description: `${appName} workspace for notes, tasks, and calendar`,
          theme_color: LIGHT_CANVAS_COLOR,
          background_color: LIGHT_CANVAS_COLOR,
          display: 'standalone',
          start_url: '/',
          scope: '/',
          icons: [
            {
              src: '/icon.svg',
              sizes: 'any',
              type: 'image/svg+xml',
              purpose: 'any maskable',
            },
          ],
        },
        workbox: {
          importScripts: ['/sw-push.js'],
          cleanupOutdatedCaches: true,
          globPatterns: ['**/*.{js,css,html,ico,svg,woff2}'],
          navigateFallback: '/index.html',
          navigateFallbackDenylist: [/^\/api\//, /^\/v1\//, /^\/health$/],
          runtimeCaching: [
            {
              urlPattern: ({ url }) =>
                url.pathname.startsWith('/api/') ||
                url.pathname.startsWith('/v1/') ||
                url.pathname === '/health',
              handler: 'NetworkOnly',
            },
            {
              urlPattern: ({ request }) => request.destination === 'font',
              handler: 'CacheFirst',
              options: {
                cacheName: 'cedar-fonts',
                expiration: {
                  maxEntries: 20,
                  maxAgeSeconds: 60 * 60 * 24 * 365,
                },
              },
            },
          ],
        },
      }),
    ],
    build: {
      target: 'es2022',
      rollupOptions: {
        output: {
          manualChunks: resolveManualChunk,
        },
      },
    },
  };
});
