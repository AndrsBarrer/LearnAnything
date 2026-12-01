import { defineConfig } from 'vite';
export default defineConfig({
  root: 'client',
  server: { host: '127.0.0.1' },
  // Pre-bundle at startup so the dev optimizer never re-bundles mid-session (it runs in the server process).
  optimizeDeps: { include: ['marked', 'dompurify', '@dagrejs/dagre', 'katex'] },
});
