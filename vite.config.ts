import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'fs';
import path from 'path';
import {defineConfig, loadEnv, type Plugin} from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { nodePolyfills } from 'vite-plugin-node-polyfills';

// pdf.js v5 necesita los WASM de JBig2/OpenJPEG/QCMS en una URL fija sin hash
// (`wasmUrl`). Copiarlos a `public/pdfjs-wasm/` asegura que Vite los sirva en dev y dist.
function syncPdfjsWasm(): void {
  const srcDir = path.resolve(__dirname, 'node_modules/pdfjs-dist/wasm');
  if (!existsSync(srcDir)) return;
  const destDir = path.resolve(__dirname, 'public/pdfjs-wasm');
  if (!existsSync(destDir)) mkdirSync(destDir, { recursive: true });
  for (const entry of readdirSync(srcDir)) {
    const srcPath = path.join(srcDir, entry);
    if (!statSync(srcPath).isFile()) continue;
    copyFileSync(srcPath, path.join(destDir, entry));
  }
}

syncPdfjsWasm();

/**
 * Serves /.well-known/appspecific/com.chrome.devtools.json on the Vite dev
 * server so Chrome 136+ doesn't log a 404 in the console.
 */
function chromeDevToolsPlugin(): Plugin {
  return {
    name: 'chrome-devtools-well-known',
    configureServer(server) {
      server.middlewares.use(
        '/.well-known/appspecific/com.chrome.devtools.json',
        (_req, res) => {
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ version: '1.0' }));
        },
      );
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  // Reenvía /api al proxy Express de Odoo (server.ts). El frontend usa rutas
  // relativas, así dispositivos en la red local (la TV) llegan al proxy a través
  // del mismo origen del que cargaron la app, sin CORS ni puertos hardcodeados.
  const odooProxy = {
    '/api': {
      target: `http://localhost:${env.ODOO_PROXY_PORT || '3001'}`,
      changeOrigin: true,
    },
  };
  return {
    plugins: [
      // Polyfill Node.js built-ins (stream, events, buffer, util, etc.)
      // required by xlsx-js-style which was built for Node environments.
      // process: false — evita que el shim de process pise variables inyectadas.
      nodePolyfills({ protocolImports: true, globals: { process: false } }),
      chromeDevToolsPlugin(),
      react(), 
      tailwindcss(),
      VitePWA({
        registerType: 'autoUpdate',
        devOptions: { enabled: true },
        workbox: {
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
          globIgnores: [
            '**/exportExcel-*.js',
            '**/satCatalogData-*.js',
            '**/vendor-recharts-*.js',
            '**/vendor-table-*.js',
            '**/vendor-pdfjs-*.js',
            '**/vendor-pdf-lib-*.js',
            '**/pdfjs-wasm/**',
          ],
          runtimeCaching: [
            {
              urlPattern: /\/api\/.*/i,
              handler: 'NetworkOnly',
            },
          ],
        },
        manifest: {
          name: 'Fábrica Visual TV',
          short_name: 'VF TV',
          description: 'Tablero de control de producción y entregas en tiempo real - SMV',
          theme_color: '#0a0a0f',
          background_color: '#0a0a0f',
          display: 'standalone',
          icons: [
            { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
            { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
            { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
            { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }
          ]
        }
      })
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string) {
            if (id.includes('node_modules')) {
              if (id.includes('firebase')) return 'vendor-firebase';
              if (id.includes('framer-motion')) return 'vendor-motion';
              if (id.includes('@tanstack/react-query')) return 'vendor-query';
              if (id.includes('@tanstack/react-table') || id.includes('@tanstack/table-core')) return 'vendor-table';
              if (id.includes('lucide-react')) return 'vendor-lucide';
              if (id.includes('date-fns')) return 'vendor-date-fns';
              if (id.includes('@base-ui')) return 'vendor-base-ui';
              if (id.includes('clsx') || id.includes('tailwind-merge') || id.includes('class-variance-authority')) return 'vendor-utils';
              if (id.includes('recharts') || id.includes('victory-vendor') || id.includes('d3-')) return 'vendor-recharts';
              if (id.includes('pdfjs-dist')) return 'vendor-pdfjs';
              if (id.includes('pdf-lib')) return 'vendor-pdf-lib';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      proxy: odooProxy,
      headers: {
        // Permissive CSP for dev: allows fonts/images from any source and
        // localhost connections, so the IDE's fonts (Perplexity CDN) and
        // Chrome DevTools probes are not blocked by the PWA Service Worker.
        'Content-Security-Policy':
          "default-src 'self'; " +
          "script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
          "style-src 'self' 'unsafe-inline' https:; " +
          "font-src 'self' https: data:; " +
          "img-src 'self' data: blob: https:; " +
          "connect-src 'self' http://localhost:* ws://localhost:* https:; " +
          "worker-src 'self' blob:;",
      },
    },
    preview: {
      proxy: odooProxy,
    },
  };
});
