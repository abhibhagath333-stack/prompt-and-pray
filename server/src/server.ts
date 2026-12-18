import http from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { createApp, isOriginAllowed } from './app.js';
import { connectDatabase } from './config/db.js';
import { env } from './config/env.js';
import { registerTrackingSocket } from './sockets/trackingSocket.js';
import { inventoryMonitorService } from './services/inventoryMonitorService.js';

async function startServer(): Promise<void> {
  const app = createApp();
  const httpServer = http.createServer(app);

  const io = new SocketIOServer(httpServer, {
    cors: {
      origin(origin, callback) {
        if (isOriginAllowed(origin)) {
          callback(null, true);
        } else {
          callback(new Error(`Socket.IO origin ${origin} blocked by CORS`), false);
        }
      },
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      credentials: true,
    },
  });

  app.set('io', io);
  registerTrackingSocket(io);

  const dbConnected = await connectDatabase();
  if (dbConnected) {
    await inventoryMonitorService.start(io);
  }

  httpServer.listen(env.port, () => {
    console.log(`[CHAIN SIGHT] Backend API + Socket.IO listening on http://localhost:${env.port}`);
    console.log(`[CHAIN SIGHT] Allowed CORS origins: ${env.allowedOrigins.join(', ')}`);
  });

  const shutdown = () => {
    void inventoryMonitorService.stop();
    io.close();
    httpServer.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 500).unref();
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer();
