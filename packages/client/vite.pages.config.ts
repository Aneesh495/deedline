import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist-pages',
    emptyOutDir: true,
    target: 'es2022',
    rollupOptions: { input: 'pages.html' },
  },
});
