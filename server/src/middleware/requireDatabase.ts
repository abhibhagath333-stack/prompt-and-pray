import type { NextFunction, Request, Response } from 'express';
import { getDatabaseStatus } from '../config/db.js';

export function requireDatabase(_req: Request, res: Response, next: NextFunction): void {
  const status = getDatabaseStatus();

  if (!status.configured) {
    res.status(503).json({
      success: false,
      error: {
        code: 'DATABASE_NOT_CONFIGURED',
        message:
          status.error ||
          'MongoDB Atlas is not configured. Set MONGODB_URI in server/.env before reading or writing shipment records.',
        details: {
          setupGuide: [
            '1. Copy chainsight/server/.env.example to chainsight/server/.env',
            '2. Set MONGODB_URI to your MongoDB Atlas connection string',
            '3. Restart the backend server and run `npm run seed`',
          ],
        },
      },
    });
    return;
  }

  if (!status.connected) {
    res.status(503).json({
      success: false,
      error: {
        code: 'DATABASE_UNAVAILABLE',
        message:
          status.error ||
          'Database connection is currently unavailable. Verify your MongoDB Atlas network access and credentials.',
      },
    });
    return;
  }

  next();
}
