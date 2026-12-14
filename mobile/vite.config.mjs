import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
  root: fileURLToPath(new URL('../src/mobile', import.meta.url)),
  base: './',
  build: { outDir: fileURLToPath(new URL('./www', import.meta.url)), emptyOutDir: true,
    commonjsOptions: { include: [/node_modules/, /src\/shared/] } },
  server: { host: '127.0.0.1', port: 5187 }
});
