import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    ssr: true,
    outDir: 'dist-server',
    emptyOutDir: true,
    sourcemap: true,
    rollupOptions: {
      input: {
        index: 'src/server/index.ts',
      },
      // Deliberately omit 'electron' so accidental Electron imports fail the server build.
      external: ['sharp', /^node:/, /^@img\//],
      output: {
        format: 'cjs',
        entryFileNames: '[name].cjs',
      },
    },
  },
});
