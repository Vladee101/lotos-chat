import http from 'node:http';
import { createApp } from './app.js';
import { config, validateConfig } from './config.js';
import { pool } from './db/index.js';
import { closeRealtime, handleUpgrade } from './realtime.js';

import { startPushWorker } from './push.js';
validateConfig();
startPushWorker();
const server = http.createServer(createApp());
server.on('upgrade', (req, socket, head) => {
  void handleUpgrade(req, socket, head);
});

server.listen(config.port, '0.0.0.0', () => {
  console.log(`Lotos Chat listening on port ${config.port}`);
});

async function shutdown(): Promise<void> {
  server.close();
  await closeRealtime();
  await pool.end();
  process.exit(0);
}

process.on('SIGTERM', () => void shutdown());
process.on('SIGINT', () => void shutdown());
