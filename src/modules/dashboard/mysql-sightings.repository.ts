import type { RowDataPacket } from 'mysql2/promise';
import { getMysqlPool } from '../../infra/mysql/mysql-client.js';

export type SightingsRow = Record<string, string>;

export interface SightingsRepository {
  getSightings(): Promise<SightingsRow[]>;
  getMonthlyHistory(): Promise<SightingsRow[]>;
}

export class MysqlSightingsRepository implements SightingsRepository {
  async getSightings(): Promise<SightingsRow[]> {
    return this.getRows('SELECT * FROM `avistamento`');
  }

  async getMonthlyHistory(): Promise<SightingsRow[]> {
    return this.getRows('SELECT * FROM dashboard_tcc.vw_avistamentos_mensal');
  }

  private async getRows(sql: string): Promise<SightingsRow[]> {
    const [rows] = await getMysqlPool().query<RowDataPacket[]>(sql);

    // Mantém o formato usado pelo serviço para datas, números e booleanos.
    return rows.map((row) => Object.fromEntries(
      Object.entries(row).map(([key, value]) => [key, toString(value)]),
    ));
  }
}

function toString(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Buffer.isBuffer(value)) {
    // MySQL BIT(1) retorna Buffer; TINYINT(1) retorna número.
    return value.length === 1 && value[0] <= 1 ? String(value[0]) : value.toString('utf8');
  }
  return String(value);
}
