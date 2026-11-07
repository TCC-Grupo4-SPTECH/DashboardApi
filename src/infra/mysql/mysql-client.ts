import { createPool, type Pool } from 'mysql2/promise';
import { env } from '../../config/env.js';

let pool: Pool | undefined;

export function getMysqlPool(): Pool {
  if (pool) return pool;

  for (const key of ['host', 'user', 'database'] as const) {
    if (!env.mysql[key]) {
      throw new Error(`Variável de ambiente obrigatória não definida: MYSQL_${key.toUpperCase()}`);
    }
  }

  pool = createPool({
    ...env.mysql,
    waitForConnections: true,
    dateStrings: true,
    supportBigNumbers: true,
    bigNumberStrings: true,
    connectTimeout: 10_000,
  });

  return pool;
}
