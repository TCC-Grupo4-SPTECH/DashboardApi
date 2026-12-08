import type { SightingsRow } from '../dashboard/mysql-sightings.repository.js';

/* Leitura tolerante das colunas da tabela `avistamento` (mesmas regras do DashboardService). */

export function normalizeKey(key: string): string {
  return key
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

function normalizedRow(row: SightingsRow): Record<string, string> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [normalizeKey(key), value]));
}

export interface Sighting {
  lat: number;
  lon: number;
  year?: number;
  /** `false` quando a linha foi marcada como fora do habitat; `undefined` se a coluna não existir/estiver vazia. */
  insideHabitat?: boolean;
  /** Nome/ID da câmera, se a tabela tiver essa coluna. */
  camera?: string;
}

const CAMERA_COLUMNS = ['camera', 'camera_id', 'id_camera', 'nome_camera', 'camera_nome', 'cameraid'];

export function toSighting(row: SightingsRow): Sighting | undefined {
  const values = normalizedRow(row);

  const coordinate = (aliases: string[]): number | undefined => {
    const raw = aliases.map((alias) => values[alias]).find(Boolean)?.replace(',', '.');
    const number = raw === undefined ? Number.NaN : Number(raw);
    return Number.isFinite(number) ? number : undefined;
  };

  const lat = coordinate(['latitude', 'lat']);
  const lon = coordinate(['longitude', 'lon', 'lng', 'long']);
  if (lat === undefined || lon === undefined) return undefined;

  const dateText = values.year ?? values.ano ?? values.date ?? values.data ?? values.timestamp ?? values.observed_at;
  const yearMatch = dateText?.match(/(?:19|20)\d{2}/);

  const habitatText = values.habitat?.trim().toLowerCase();
  const insideHabitat = ['true', '1', 'sim', 'yes'].includes(habitatText ?? '')
    ? true
    : ['false', '0', 'nao', 'no'].includes(habitatText ?? '')
      ? false
      : undefined;

  const camera = CAMERA_COLUMNS.map((column) => values[column]?.trim()).find(Boolean);

  return { lat, lon, year: yearMatch ? Number(yearMatch[0]) : undefined, insideHabitat, camera };
}
