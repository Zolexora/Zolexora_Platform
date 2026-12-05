import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';

export default defineConfig({
  envPrefix: [
    'VITE_',
    'AUTH_SERVICE_PUBLIC_URL',
    'MYACCOUNT_PUBLIC_URL',
    'MYACCOUNT_TURNSTILE_SITE_KEY',
    'TURNSTILE_SITE_KEY',
    'MYACCOUNT_NEXT_PUBLIC_FIREBASE_',
    'NEXT_PUBLIC_FIREBASE_',
    'NEXT_PUBLIC_FLEETCORES_CLIENT_FIREBASE_',
  ],
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'dev-env-config-stub',
      configureServer(server) {
        server.middlewares.use('/env-config.js', (_req, res) => {
          res.setHeader('Content-Type', 'application/javascript');
          res.end('window.__ENV__ = {};');
        });
      },
    },
  ],
  resolve: {
    alias: { '@': path.resolve(__dirname, './src') },
    dedupe: ['react', 'react-dom', 'firebase'],
  },
  optimizeDeps: {
    include: ['react', 'react-dom'],
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          'vendor-react': ['react', 'react-dom', 'react-router-dom'],
          'vendor-firebase': ['firebase/app', 'firebase/auth'],
          'vendor-icons': ['lucide-react'],
        },
      },
    },
  },
  server: {
    port: 3082,
  },
});
