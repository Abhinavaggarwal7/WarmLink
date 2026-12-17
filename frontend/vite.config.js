import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { createLambdaApiPlugin } from './server/lambdaApi.js';

const frontendRoot = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig(({ mode }) => {
  const loaded = loadEnv(mode, frontendRoot, '');
  const serverEnv = {
    AWS_REGION: loaded.AWS_REGION,
    AWS_PROFILE: loaded.AWS_PROFILE,
    LAMBDA_FUNCTION_NAME: loaded.LAMBDA_FUNCTION_NAME,
    DEMO_KEY: loaded.DEMO_KEY,
  };

  return {
    plugins: [react(), createLambdaApiPlugin(serverEnv)],
    server: {
      host: '127.0.0.1',
      port: 5173,
      strictPort: true,
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks: {
            vendor: ['react', 'react-dom', 'react-router-dom'],
            charts: ['recharts'],
          },
        },
      },
    },
  };
});
