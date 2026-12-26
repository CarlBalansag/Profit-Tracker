import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { CHANGELOG } from './src/data/changelog.js'

const APP_VERSION = CHANGELOG[0].version

// <meta name="app-version">: qa/live-check.mjs reads which version is live.
const versionTag = {
  name: 'app-version',
  transformIndexHtml: () => [{ tag: 'meta', attrs: { name: 'app-version', content: APP_VERSION }, injectTo: 'head' }],
}

// https://vite.dev/config/
export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(APP_VERSION) },
  plugins: [
    react(),
    versionTag,
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['favicon.svg'],
      // Push notification handlers (public/push-sw.js) run inside the
      // generated service worker.
      workbox: { importScripts: ['push-sw.js'] },
      manifest: {
        name: 'Profit Tracker',
        short_name: 'Profit Tracker',
        description: 'Track your arbitrage and optimize your cashflow',
        theme_color: '#0f0f1a',
        background_color: '#0f0f1a',
        display: 'standalone',
        scope: '/',
        start_url: '/',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' }
        ]
      }
    })
  ],
  build: {
    // Small files are normally written into the code. Not the logos: each one
    // then only downloads when it's shown.
    assetsInlineLimit: (file) => (file.endsWith('.webp') ? false : undefined),
    rollupOptions: {
      output: {
        // All icons in one file, instead of dozens of tiny ones per page, and
        // React in its own, so a new release doesn't make people download it again.
        manualChunks: (id) => {
          const file = id.replace(/\\/g, '/')
          if (file.includes('/node_modules/lucide-react/')) return 'icons'
          if (/\/node_modules\/(react|react-dom|scheduler)\//.test(file)) return 'react'
          return undefined
        },
      },
    },
  },
  test: {
    // Gives tests a working localStorage on Node 25+ (see the file).
    setupFiles: ['./src/test/setupStorage.js', './src/test/setupDom.js'],
  },
})
