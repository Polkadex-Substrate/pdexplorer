import { defineConfig } from 'vite';
import { fileURLToPath } from 'node:url';
export default defineConfig({
    root: fileURLToPath(new URL('../', import.meta.url)),
    publicDir: false,
    build: {
        target: 'esnext', outDir: 'outputs/parity-fixture', emptyOutDir: true,
        rollupOptions: { input: fileURLToPath(new URL('./fixture.html', import.meta.url)) }
    }
});
