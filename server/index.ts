import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { createApp } from './app.ts';
import { ApiError } from './errors.ts';
import { Store } from './store.ts';

export function listenOptions() {
  return { hostname: '127.0.0.1', port: Number(process.env.PORT || 8787) };
}

if (import.meta.main) {
  try {
    const app = createApp(new Store());
    serve({ fetch: app.fetch, websocket: { server: new WebSocketServer({ noServer: true }) }, ...listenOptions() });
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    console.error(error.message);
    process.exitCode = 1;
  }
}
