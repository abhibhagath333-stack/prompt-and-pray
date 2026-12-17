import mongoose from 'mongoose';
import { env } from './env.js';

export interface DatabaseStatus {
  configured: boolean;
  connected: boolean;
  status: 'connected' | 'disconnected' | 'not_configured';
  readyState: number;
  error: string | null;
}

let lastConnectionError: string | null = null;

function isPlaceholderUri(uri: string): boolean {
  return (
    !uri ||
    uri.includes('<db_username>') ||
    uri.includes('<db_password>') ||
    uri.includes('<username>') ||
    uri.includes('<password>') ||
    uri.includes('<cluster-url>')
  );
}

export function getDatabaseStatus(): DatabaseStatus {
  const rawUri =
    process.env.MONGODB_URI !== undefined ? process.env.MONGODB_URI : env.mongoUri;
  const uri = (rawUri || '').trim();
  const configured = !isPlaceholderUri(uri);
  const connected = mongoose.connection.readyState === 1;

  let error = lastConnectionError;
  if (!configured) {
    error =
      'MongoDB Atlas is not configured. Edit chainsight/server/.env and set MONGODB_URI to your MongoDB Atlas connection string, then run `npm run seed`.';
  }

  const status: DatabaseStatus['status'] = !configured
    ? 'not_configured'
    : connected
      ? 'connected'
      : 'disconnected';

  return {
    configured,
    connected,
    status,
    readyState: mongoose.connection.readyState,
    error,
  };
}

export async function connectDatabase(overrideUri?: string): Promise<boolean> {
  const uri = (overrideUri ?? process.env.MONGODB_URI ?? env.mongoUri ?? '').trim();

  if (isPlaceholderUri(uri)) {
    lastConnectionError =
      'MONGODB_URI is missing or still contains template placeholders. Database operations are disabled until configured in server/.env.';
    console.error(`[CHAIN SIGHT] Setup Required: ${lastConnectionError}`);
    return false;
  }

  mongoose.connection.on('disconnected', () => {
    lastConnectionError = 'MongoDB connection lost. Waiting for reconnection.';
  });

  mongoose.connection.on('error', (err) => {
    lastConnectionError = `MongoDB connection error: ${err.message}`;
  });

  try {
    await mongoose.connect(uri, {
      serverSelectionTimeoutMS: 15000,
      family: 4,
    });
    lastConnectionError = null;
    console.log('[CHAIN SIGHT] Connected to MongoDB Atlas.');
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown MongoDB connection error';
    lastConnectionError = `Failed to connect to MongoDB Atlas: ${message}`;
    console.error(`[CHAIN SIGHT] ${lastConnectionError}`);
    return false;
  }
}
