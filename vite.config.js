import { spawn } from 'node:child_process';

// `npm run dev` also starts the map editor's backend (scripts/edit_server.py, port 5174); /api is proxied to it. Only in dev mode, never in a build.
const editServer = () => ({
  name: 'edit-server',
  apply: 'serve',
  configureServer(server) {
    const child = spawn('.venv/bin/python', ['scripts/edit_server.py', '--port', '5174'], { stdio: 'inherit' });
    child.on('error', (e) => console.warn('[edit-server] not started:', e.message));
    const stop = () => child.kill();
    server.httpServer?.on('close', stop);
    process.on('exit', stop);
  },
});

export default {
  base: './',
  build: { target: 'es2022' },
  plugins: [editServer()],
  server: { proxy: { '/api': 'http://127.0.0.1:5174' } },
};
