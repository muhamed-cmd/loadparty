import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: {
      server: 'src/server/main.ts',
      cli: 'src/cli/index.ts',
      probe: 'src/probe/cli.ts',
    },
    format: ['esm'],
    target: 'node24',
    platform: 'node',
    outDir: 'dist',
    clean: false,
    splitting: false,
    sourcemap: false,
    dts: false,
    external: ['playwright', 'hono', '@hono/node-server', 'commander', 'dotenv', 'zod'],
    banner: { js: '#!/usr/bin/env node' },
  },
]);
