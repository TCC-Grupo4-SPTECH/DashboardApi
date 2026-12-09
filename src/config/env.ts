import 'dotenv/config';

type Environment = 'development' | 'test' | 'production';

function getEnvironment(): Environment {
  const value = process.env.NODE_ENV ?? 'development';

  if (value === 'development' || value === 'test' || value === 'production') {
    return value;
  }

  throw new Error('NODE_ENV deve ser development, test ou production.');
}

function optionalUrl(name: string): string | undefined {
  const value = process.env[name]?.trim();
  if (!value) return undefined;

  try {
    return new URL(value).toString();
  } catch {
    throw new Error(`Variável ${name} deve conter uma URL válida.`);
  }
}

function optionalString(name: string): string | undefined {
  return process.env[name]?.trim() || undefined;
}

function positiveInteger(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;

  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Variável ${name} deve ser um inteiro positivo.`);
  }

  return parsed;
}

export const env = {
  nodeEnv: getEnvironment(),
  port: Number(process.env.PORT ?? 3000),
  weatherApiKey: optionalString('WEATHER_API_KEY'),
  weatherApiBaseUrl: optionalUrl('WEATHER_API_BASE_URL') ?? 'https://api.weatherapi.com/v1/',
  weatherRequestTimeoutMs: positiveInteger('WEATHER_REQUEST_TIMEOUT_MS', 10_000),
  aws: {
    region: optionalString('AWS_REGION'),
    s3Bucket: optionalString('AWS_S3_BUCKET'),
    deforestationKey: optionalString('DASHBOARD_DEFORESTATION_S3_KEY')
      ?? 'dashboard/analysis/desmatamento_pantanal_simplificado.geojson',
    fireKey: optionalString('DASHBOARD_FIRE_S3_KEY')
      ?? 'dashboard/queimadas/hist/foco_2025.csv',
  },
  mysql: {
    host: optionalString('MYSQL_HOST'),
    port: positiveInteger('MYSQL_PORT', 3306),
    user: optionalString('MYSQL_USER'),
    password: process.env.MYSQL_PASSWORD ?? '',
    database: optionalString('MYSQL_DATABASE'),
    connectionLimit: positiveInteger('MYSQL_CONNECTION_LIMIT', 10),
  },
} as const;
