import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  build: {
    assetsInlineLimit(filePath, content) {
      if (filePath.endsWith('.woff2')) return false;
      return content.byteLength < 4096;
    },
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: [
        'riders-favicon-16.png',
        'riders-favicon-32.png',
        'riders-favicon.ico',
        'riders-apple-touch-180.png',
        'notification-icon.png',
        'notification-icon-transparent.png',
      ],
      manifest: {
        name: 'Riders Delivery',
        short_name: 'Riders',
        description: 'Book motorcycle deliveries with Riders.',
        theme_color: '#ffffff',
        background_color: '#FFFFFF',
        // The installed Android package paints the system navigation bar from these
        // manifest colors. The page theme-color meta updates the status bar only.
        theme_colors: [{ color: '#101614', media: '(prefers-color-scheme: dark)' }],
        background_colors: [{ color: '#101614', media: '(prefers-color-scheme: dark)' }],
        user_preferences: {
          color_scheme: {
            dark: {
              theme_color: '#101614',
              background_color: '#101614',
            },
          },
        },
        display: 'standalone',
        start_url: '/',
        scope: '/',
        lang: 'en',
        icons: [
          {
            src: '/riders-icon-192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/riders-icon-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: '/riders-maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webp,woff,woff2}'],
        globIgnores: ['**/node_modules/**/*', 'sw.js', 'workbox-*.js'],
      },
      devOptions: {
        enabled: false,
      },
    }),
  ],
  server: {
    port: 5174,
    proxy: {
      '/auth': 'http://127.0.0.1:3000',
      '/customers': 'http://127.0.0.1:3000',
      '/service-area': 'http://127.0.0.1:3000',
    },
  },
});
