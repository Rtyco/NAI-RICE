import { promises as fs } from 'node:fs';
import path from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import { buildRuntimeDepsLockfile } from './electron/services/docker/DockerBundle';

function emitRuntimeDepsLockfile(): Plugin {
  return {
    name: 'emit-runtime-deps-lockfile',
    async closeBundle() {
      const root = process.cwd();
      const [pkgRaw, lockRaw] = await Promise.all([
        fs.readFile(path.join(root, 'package.json'), 'utf8'),
        fs.readFile(path.join(root, 'package-lock.json'), 'utf8'),
      ]);
      const { depsPackageJson, depsPackageLockJson } = buildRuntimeDepsLockfile(
        JSON.parse(pkgRaw) as Parameters<typeof buildRuntimeDepsLockfile>[0],
        JSON.parse(lockRaw) as Parameters<typeof buildRuntimeDepsLockfile>[1],
      );
      const outDir = path.join(root, 'dist-server');
      await fs.writeFile(path.join(outDir, 'deps-package.json'), depsPackageJson, 'utf8');
      await fs.writeFile(path.join(outDir, 'deps-package-lock.json'), depsPackageLockJson, 'utf8');
    },
  };
}

export default defineConfig({
  plugins: [emitRuntimeDepsLockfile()],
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
