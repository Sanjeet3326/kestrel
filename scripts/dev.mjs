// Development: compile main/preload in watch mode, serve the UI with Vite (hot reload), run Electron against it.
import { spawn } from 'node:child_process';
import { createServer } from 'vite';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const electronBin = require('electron');
const run = (cmd, args, opts = {}) => spawn(cmd, args, { stdio: 'inherit', shell: process.platform === 'win32', ...opts });

const first = run('npx', ['tsc', '-p', 'tsconfig.node.json']);
await new Promise((resolve, reject) => first.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('tsc failed')))));
run('npx', ['tsc', '-p', 'tsconfig.node.json', '--watch', '--preserveWatchOutput']);
const server = await createServer({ configFile: 'vite.config.mts' });
await server.listen();
const url = server.resolvedUrls.local[0];
const app = run(electronBin, ['.'], { env: { ...process.env, KESTREL_DEV_URL: url } });
app.on('exit', async () => { await server.close(); process.exit(0); });
