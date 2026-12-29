import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { appVersion } from './src/shared/version.ts';

export default defineConfig({
  root: 'src',
  envDir: '..',
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  build: { outDir: '../dist', emptyOutDir: true },
});
