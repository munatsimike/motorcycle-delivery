import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://www.riders.co.zw',
  build: { inlineStylesheets: 'never' },
  vite: { build: { assetsInlineLimit: 0 } },
  trailingSlash: 'never',
});
