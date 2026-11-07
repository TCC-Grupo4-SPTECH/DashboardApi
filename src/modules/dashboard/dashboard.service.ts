import { MysqlSightingsRepository, type SightingsRepository, type SightingsRow } from './mysql-sightings.repository.js';
type GeoJsonFeature = { type: 'Feature'; geometry: unknown; properties?: Record<string, unknown> | null };
type FeatureCollection = { type: 'FeatureCollection'; features: GeoJsonFeature[] };

export interface GeneralKpis {
  year: number;
  sightingsComparedToPreviousYear: {
    current: number;
    previous: number;
    difference: number;
    percentage: number;
  };
  sightingsOutsideHabitat: { count: number; percentage: number };
  sightingsInAffectedAreas: { count: number; percentage: number };
  totalAnnualSightings: number;
  deforestationGrowth: { percentage: number; mocked: true };
  fireTrend: { trend: 'start' | 'increase'; mocked: true };
}

export interface MonthlyHistoryItem {
  month: number;
  currentYear: number;
  previousYear: number;
  historicalAverage: number;
}

export class DashboardService {
  constructor(
    private readonly sightingsRepository: SightingsRepository = new MysqlSightingsRepository(),
  ) {}

  async getGeneralKpis(year = new Date().getFullYear()): Promise<GeneralKpis> {
    const rows = await this.sightingsRepository.getSightings();
    const currentYearRows = rows.filter((row) => getYear(row) === year);
    const previousYearRows = rows.filter((row) => getYear(row) === year - 1);
    const current = currentYearRows.length;
    const previous = previousYearRows.length;
    const outsideHabitat = currentYearRows.filter((row) => getBoolean(row, ['habitat']) === false).length;
    const affectedAreas = currentYearRows.filter((row) =>
      getBoolean(row, ['area afetada', 'área afetada', 'area_afetada', 'affected area']) === true,
    ).length;

    return {
      year,
      sightingsComparedToPreviousYear: {
        current,
        previous,
        difference: current - previous,
        percentage: percentageChange(current, previous),
      },
      sightingsOutsideHabitat: { count: outsideHabitat, percentage: percentageOf(outsideHabitat, current) },
      sightingsInAffectedAreas: { count: affectedAreas, percentage: percentageOf(affectedAreas, current) },
      totalAnnualSightings: current,
      deforestationGrowth: { percentage: 12.4, mocked: true },
      fireTrend: { trend: 'increase', mocked: true },
    };
  }

  async getGeneralHistory(): Promise<MonthlyHistoryItem[]> {
    const rows = await this.sightingsRepository.getMonthlyHistory();
    const historyByMonth = new Map<number, MonthlyHistoryItem>();
    const [currentYearColumn, previousYearColumn] = getObservationYearColumns(rows);

    for (const row of rows) {
      const month = getMonth(row);
      if (month === undefined) continue;

      historyByMonth.set(month, {
        month,
        currentYear: getValue(row, [
          'currentyear',
          'current_year',
          'atual',
          'ano_atual',
          ...(currentYearColumn ? [currentYearColumn] : []),
        ]),
        previousYear: getValue(row, [
          'previousyear',
          'previous_year',
          'anopassado',
          'ano_passado',
          'last_year',
          ...(previousYearColumn ? [previousYearColumn] : []),
        ]),
        historicalAverage: getValue(row, [
          'historicalaverage',
          'historical_average',
          'average',
          'media',
          'media_anos_anteriores',
          'media_avistamentos_anos_anteriores',
        ]),
      });
    }

    return Array.from({ length: 12 }, (_, index) => {
      const month = index + 1;
      return historyByMonth.get(month) ?? {
        month,
        currentYear: 0,
        previousYear: 0,
        historicalAverage: 0,
      };
    });
  }

  async getMacawMap(): Promise<FeatureCollection> {
    return {
      type: 'FeatureCollection',
      features: await this.getMacawFeatures(),
    };
  }

  private async getMacawFeatures(): Promise<GeoJsonFeature[]> {
    return (await this.sightingsRepository.getSightings())
      .flatMap((row) => {
        const latitude = getCoordinate(row, ['latitude', 'lat']);
        const longitude = getCoordinate(row, ['longitude', 'lon', 'lng', 'long']);

        if (latitude === undefined || longitude === undefined) return [];

        const year = getYear(row);
        const values = normalizedRow(row);

        return [{
          type: 'Feature' as const,
          geometry: { type: 'Point', coordinates: [longitude, latitude] },
          properties: {
            ...row,
            latitude,
            longitude,
            year,
            species: values.yolo_class,
            layer: 'macaw',
          },
        }];
      });
  }
}

function normalizedRow(row: SightingsRow): Record<string, string> {
  return Object.fromEntries(Object.entries(row).map(([key, value]) => [normalizeKey(key), value]));
}

function normalizeKey(key: string): string {
  return key
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim();
}

function getYear(row: SightingsRow): number | undefined {
  const values = normalizedRow(row);
  const candidate = values.year ?? values.ano ?? values.date ?? values.data ?? values.timestamp ?? values.observed_at;
  const match = candidate?.match(/(?:19|20)\d{2}/);
  return match ? Number(match[0]) : undefined;
}

function getMonth(row: SightingsRow): number | undefined {
  const values = normalizedRow(row);
  const raw = values.month ?? values.mes ?? values.date ?? values.data ?? values.timestamp ?? values.observed_at;
  if (!raw) return undefined;

  const numericMonth = Number(raw);
  if (Number.isInteger(numericMonth) && numericMonth >= 1 && numericMonth <= 12) return numericMonth;

  const monthByName: Record<string, number> = {
    janeiro: 1,
    fevereiro: 2,
    marco: 3,
    abril: 4,
    maio: 5,
    junho: 6,
    julho: 7,
    agosto: 8,
    setembro: 9,
    outubro: 10,
    novembro: 11,
    dezembro: 12,
  };
  const namedMonth = monthByName[normalizeKey(raw)];
  if (namedMonth) return namedMonth;

  const dateMatch = raw.match(/(?:19|20)\d{2}[-/](\d{1,2})/);
  const month = dateMatch ? Number(dateMatch[1]) : Number.NaN;
  return Number.isInteger(month) && month >= 1 && month <= 12 ? month : undefined;
}

function getValue(row: SightingsRow, aliases: string[]): number {
  const values = normalizedRow(row);
  const raw = aliases.map(normalizeKey).map((alias) => values[alias]).find((value) => value !== undefined);
  if (raw === undefined) return 0;

  const value = Number(raw.replace(',', '.'));
  return Number.isFinite(value) ? value : 0;
}

function getObservationYearColumns(rows: SightingsRow[]): string[] {
  const headers = new Set(rows.flatMap((row) => Object.keys(normalizedRow(row))));

  return [...headers]
    .filter((header) => /^avistamentos_(?:19|20)\d{2}$/.test(header))
    .sort((first, second) => Number(second.slice(-4)) - Number(first.slice(-4)));
}

function getCoordinate(row: SightingsRow, aliases: string[]): number | undefined {
  const values = normalizedRow(row);
  const raw = aliases.map((alias) => values[alias]).find(Boolean)?.replace(',', '.');
  const number = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(number) ? number : undefined;
}

function getBoolean(row: SightingsRow, aliases: string[]): boolean | undefined {
  const values = normalizedRow(row);
  const raw = aliases.map(normalizeKey).map((alias) => values[alias]).find((value) => value !== undefined);
  if (!raw) return undefined;

  const value = raw.trim().toLowerCase();
  if (['true', '1', 'sim', 'yes'].includes(value)) return true;
  if (['false', '0', 'nao', 'não', 'no'].includes(value)) return false;
  return undefined;
}

function percentageOf(value: number, total: number): number {
  return total === 0 ? 0 : round((value / total) * 100);
}

function percentageChange(current: number, previous: number): number {
  return previous === 0 ? 0 : round(((current - previous) / previous) * 100);
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

