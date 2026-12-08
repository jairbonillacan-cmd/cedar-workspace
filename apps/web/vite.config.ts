import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { type HtmlTagDescriptor, type Plugin, defineConfig, loadEnv } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

const DEFAULT_APP_NAME = 'Cedar';
const LIGHT_CANVAS_COLOR = '#fbf9fc';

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

function createFontPreloadPlugin(): Plugin {
  return {
    name: 'cedar-font-preload',
    transformIndexHtml: {
      order: 'post',
      handler(_html, ctx) {
        if (!ctx.bundle) {
          return [];
        }
        const tags: HtmlTagDescriptor[] = [];
        for (const fileName of Object.keys(ctx.bundle)) {
          if (
            fileName.endsWith('.woff2') &&
            (fileName.includes('dm-sans-latin-400-normal') ||
              fileName.includes('dm-sans-latin-500-normal') ||
              fileName.includes('dm-sans-latin-600-normal'))
          ) {
            tags.push({
              tag: 'link',
              attrs: {
                rel: 'preload',
                as: 'font',
                type: 'font/woff2',
                href: `/${fileName}`,
                crossorigin: true,
              },
              injectTo: 'head',
            });
          }
        }
        return tags;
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

  // Keep motion/framer-motion and lucide-react un-grouped so Rollup splits async
  // features and tree-shakes icons into each route chunk (inlining boot icons
  // into index-*.js, which Workbox precaches for offline startup).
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
      createHtmlBrandPlugin(appName, appShortName),
      createFontPreloadPlugin(),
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
          globPatterns: [
            'index.html',
            'icon.svg',
            'theme-init.js',
            'assets/index-*.{js,css}',
            'assets/vendor-react-*.js',
            'assets/dm-sans-latin-400-normal-*.woff2',
            'assets/dm-sans-latin-500-normal-*.woff2',
            'assets/dm-sans-latin-600-normal-*.woff2',
          ],
          globIgnores: [
            '**/sw-push.js',
            '**/registerSW.js',
            '**/SettingsView-*',
            '**/CalendarWorkspace-*',
            '**/AuthScreen-*',
            '**/DateTimePickers-*',
            '**/TaskDetailModal-*',
            '**/CommandPalette-*',
            '**/Ai*',
            '**/Agent*',
            '**/CreditMeter-*',
            '**/compressImage-*',
          ],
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
              urlPattern: ({ url, request }) =>
                url.pathname.startsWith('/assets/') && request.method === 'GET',
              handler: 'CacheFirst',
              options: {
                cacheName: 'cedar-hashed-assets-v1',
                expiration: {
                  maxEntries: 120,
                  maxAgeSeconds: 60 * 60 * 24 * 30,
                },
                cacheableResponse: {
                  statuses: [0, 200],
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
