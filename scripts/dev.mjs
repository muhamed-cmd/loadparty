#!/usr/bin/env node
// Start the API + embedded probe (tsx) and the Vite dev server together.
import { spawn } from 'node:child_process';

const env = { ...process.env, PORT: process.env.PORT || '4310', PUBLIC_URL: process.env.PUBLIC_URL || 'http://localhost:5173' };
const children = [];
let exiting = false;
function shutdown(code = 0) {
  if (exiting) return;
  exiting = true;
  for (const c of children) {
    try { c.kill('SIGTERM'); } catch {}
  }
  setTimeout(() => process.exit(code), 300);
}
function run(label, cmd, args, extraEnv = {}) {
  const child = spawn(cmd, args, { stdio: 'inherit', env: { ...env, ...extraEnv } });
  child.on('exit', (code) => {
    if (!exiting && code && code !== 0) {
      console.error(`[dev] ${label} exited with ${code}`);
      shutdown(code);
    }
  });
  children.push(child);
  return child;
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

console.log('Starting LoadParty dev stack…');
console.log('  API + probe: http://localhost:4310');
console.log('  Web (Vite):  http://localhost:5173\n');
run('server', 'pnpm', ['exec', 'tsx', 'src/server/index.ts']);
run('web', 'pnpm', ['exec', 'vite']);
