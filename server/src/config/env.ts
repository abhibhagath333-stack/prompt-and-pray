import 'dotenv/config';

export interface EnvConfig {
  port: number;
  nodeEnv: string;
  clientOrigin: string;
  allowedOrigins: string[];
  mongoUri: string;
}

const configuredOrigins = (process.env.CLIENT_ORIGIN || 'http://localhost:5173')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean);

const devLoopbackOrigins =
  (process.env.NODE_ENV || 'development') === 'development'
    ? [
        'http://localhost:5173',
        'http://127.0.0.1:5173',
        'http://localhost:5174',
        'http://127.0.0.1:5174',
      ]
    : [];

export const env: EnvConfig = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  clientOrigin: configuredOrigins[0] || 'http://localhost:5173',
  allowedOrigins: Array.from(new Set([...configuredOrigins, ...devLoopbackOrigins])),
  mongoUri: (process.env.MONGODB_URI || '').trim(),
};
