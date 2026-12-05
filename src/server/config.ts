export const config = {
  env: process.env.NODE_ENV ?? 'development',
  port: Number(process.env.PORT ?? 3000),
  appOrigin: process.env.APP_ORIGIN ?? 'http://localhost:5173',
  databaseUrl: process.env.DATABASE_URL ?? 'postgresql://lotoschat:lotoschat@127.0.0.1:55432/lotoschat',
  sessionSecret: process.env.SESSION_SECRET ?? 'development-only-change-me',
  sessionTtlHours: Number(process.env.SESSION_TTL_HOURS ?? 168),
  bcryptRounds: Number(process.env.BCRYPT_ROUNDS ?? 12),
  bplus: {
    baseUrl: process.env.BPLUS_BASE_URL ?? 'https://lotos.b-plus.pro/BpApi/index.php',
    token: process.env.BPLUS_API_TOKEN ?? '',
    openUrlTemplate: process.env.BPLUS_OPEN_URL_TEMPLATE ?? '',
    webHost: process.env.BPLUS_WEB_HOST ?? 'lotos.b-plus.pro',
    timeoutMs: Number(process.env.BPLUS_TIMEOUT_MS ?? 30000),
    connectTimeoutMs: Number(process.env.BPLUS_CONNECT_TIMEOUT_MS ?? 15000),
    mock: process.env.BPLUS_MOCK === 'true',
  },
} as const;

export function validateConfig(): void {
  if (config.env === 'production' && config.sessionSecret === 'development-only-change-me') {
    throw new Error('SESSION_SECRET must be configured in production');
  }
  if (!config.databaseUrl || config.bcryptRounds < 10 || config.bcryptRounds > 15) {
    throw new Error('Invalid database or password hashing configuration');
  }
}
