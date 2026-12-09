import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { Readable } from 'node:stream';
import { env } from '../../config/env.js';
import { MysqlSightingsRepository, type SightingsRepository, type SightingsRow } from '../dashboard/mysql-sightings.repository.js';

export const FIRE_ALLOWED_RADII_KM = [5, 10, 25] as const;

export class FireDataError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

interface FireRecord {
  latitude: number;
  longitude: number;
  date: Date;
  year: number;
  month: number;
  frp: number;
  dryDays: number;
  fireRisk: number;
}

interface SightingRecord {
  latitude: number;
  longitude: number;
  date: Date;
  camera: string;
}

export interface FireAnalysis {
  year: number;
  radiusKm: number;
  kpis: { label: string; value: string; hint: string; tone: 'neutral' | 'alert' | 'positive' }[];
  monthly: { month: number; fires: number | null; sightings: number | null; sightingsPrevYear: number }[];
  byDistance: { band: string; rate: number; cameraDays: number }[];
  hotspots: { lat: number; lon: number; date: string; frp: number }[];
  cameras: { id: string; lat: number; lon: number }[];
  table: { columns: string[]; rows: { camera: string; cells: string[]; status: 'alert' | 'warn' | 'ok'; statusLabel: string }[] };
  insights: string[];
  source: { fires: number; sightings: number; loadedAt: string };
}

const MONTHS = 12;
const MAX_SCOPE_DISTANCE_KM = 100;
const MAX_HOTSPOTS = 5000;
const BANDS = [
  { label: '0–5 km', max: 5 },
  { label: '5–10 km', max: 10 },
  { label: '10–25 km', max: 25 },
  { label: '25–50 km', max: 50 },
  { label: '> 50 km', max: Infinity },
];

let s3Client: S3Client | undefined;

export class FireAnalysisService {
  constructor(private readonly repository: SightingsRepository = new MysqlSightingsRepository()) {}

  async getAnalysis(year: number, radiusKm: number): Promise<FireAnalysis> {
    const rows = await this.repository.getSightings();
    const allSightings = rows.flatMap((row) => toSighting(row) ?? []);
    const sightings = allSightings.filter((sighting) => sighting.date.getFullYear() === year);
    const previousSightings = allSightings.filter((sighting) => sighting.date.getFullYear() === year - 1);
    const cameras = groupCameras(allSightings);
    const scopeFires = await readFireRecords(year, cameras);

    const monthly = Array.from({ length: MONTHS }, (_, index) => ({
      month: index + 1,
      fires: countByMonth(scopeFires, index + 1),
      sightings: countSightingsByMonth(sightings, index + 1),
      sightingsPrevYear: countSightingsByMonth(previousSightings, index + 1),
    }));

    const cameraStats = cameras.map((camera) => {
      const nearby = scopeFires.filter((fire) => distanceKm(camera.latitude, camera.longitude, fire.latitude, fire.longitude) <= radiusKm);
      const nearest = nearestFire(camera.latitude, camera.longitude, scopeFires);
      const firstEvent = nearby.sort((a, b) => a.date.getTime() - b.date.getTime())[0];
      const before = firstEvent ? countInWindow(sightings, camera, addDays(firstEvent.date, -30), firstEvent.date) : 0;
      const after = firstEvent ? countInWindow(sightings, camera, firstEvent.date, addDays(firstEvent.date, 30)) : 0;
      const variation = before ? ((after - before) / before) * 100 : null;
      return { camera, nearby, nearest, firstEvent, before, after, variation };
    });

    const totalSightings = sightings.length;
    const exposedSightings = sightings.filter((sighting) => nearestFire(sighting.latitude, sighting.longitude, scopeFires).distanceKm <= radiusKm).length;
    const totalBefore = cameraStats.reduce((sum, item) => sum + item.before, 0);
    const totalAfter = cameraStats.reduce((sum, item) => sum + item.after, 0);
    const afterChange = totalBefore ? ((totalAfter - totalBefore) / totalBefore) * 100 : undefined;
    const correlation = pearson(cameraStats.map((item) => ({ x: item.nearby.length, y: countSightingsForCamera(sightings, item.camera) })));
    const exposedCameras = cameraStats.filter((item) => item.nearby.length > 0).length;
    const maxDryDays = scopeFires.reduce((max, fire) => Math.max(max, fire.dryDays), 0);

    return {
      year,
      radiusKm,
      kpis: [
        { label: 'FOCOS DE CALOR NO ANO', value: formatInt(scopeFires.length), hint: `registros próximos aos locais monitorados em ${year}`, tone: 'neutral' },
        { label: `AVISTAMENTOS A ATÉ ${radiusKm} KM DE FOCOS`, value: formatPercentage(exposedSightings, totalSightings), hint: `${exposedSightings} de ${totalSightings} avistamentos`, tone: 'neutral' },
        { label: 'VARIAÇÃO APÓS O FOGO (30 DIAS)', value: afterChange === undefined ? '—' : formatSignedPercentage(afterChange), hint: afterChange === undefined ? 'sem foco próximo com registros antes e depois' : 'comparação dos 30 dias depois com os 30 dias anteriores', tone: afterChange !== undefined && afterChange < 0 ? 'alert' : 'neutral' },
        { label: 'CORRELAÇÃO FOCOS × AVISTAMENTOS', value: correlation === undefined ? '—' : `r = ${formatSigned(correlation.r)}`, hint: correlation === undefined ? 'precisa de variação entre pelo menos 3 locais' : 'relação entre focos próximos e registros por local', tone: 'neutral' },
        { label: 'LOCAIS COM FOCOS PRÓXIMOS', value: `${exposedCameras} de ${cameras.length}`, hint: `com ao menos 1 foco a até ${radiusKm} km`, tone: 'neutral' },
        { label: 'MAIOR SEQUÊNCIA SEM CHUVA', value: maxDryDays ? `${formatInt(maxDryDays)} dias` : '—', hint: 'entre os focos considerados na análise', tone: maxDryDays >= 15 ? 'alert' : 'neutral' },
      ],
      monthly,
      byDistance: buildDistanceBands(sightings, scopeFires),
      hotspots: scopeFires.slice(0, MAX_HOTSPOTS).map((fire) => ({ lat: fire.latitude, lon: fire.longitude, date: fire.date.toISOString(), frp: fire.frp })),
      cameras: cameras.map(({ id, latitude, longitude }) => ({ id, lat: latitude, lon: longitude })),
      table: {
        columns: [`Focos a ≤ ${radiusKm} km`, 'Avist. 30 d antes', 'Avist. 30 d depois', 'Variação'],
        rows: cameraStats
          .filter((item) => item.nearby.length > 0 || item.before > 0 || item.after > 0)
          .sort((a, b) => b.nearby.length - a.nearby.length)
          .map((item) => {
            const variation = item.variation;
            const status = variation !== null && variation <= -40 ? 'alert' : variation !== null && variation <= -15 ? 'warn' : 'ok';
            return {
              camera: item.camera.id,
              cells: [formatInt(item.nearby.length), formatInt(item.before), formatInt(item.after), variation === null ? '—' : formatSignedPercentage(variation)],
              status,
              statusLabel: status === 'alert' ? 'Queda forte' : status === 'warn' ? 'Queda moderada' : 'Estável',
            };
          }),
      },
      insights: buildInsights(scopeFires, exposedSightings, totalSightings, afterChange),
      source: { fires: scopeFires.length, sightings: totalSightings, loadedAt: new Date().toISOString() },
    };
  }
}

async function openFireSource(): Promise<NodeJS.ReadableStream> {
  const localPath = process.env.FIRE_LOCAL_PATH?.trim();
  if (localPath) return createReadStream(localPath, { encoding: 'utf8' });
  const { region, s3Bucket, fireKey } = env.aws;
  if (!region || !s3Bucket || !fireKey) throw new FireDataError('A fonte de focos de calor não está configurada.', 503);
  s3Client ??= new S3Client({ region });
  try {
    const object = await s3Client.send(new GetObjectCommand({ Bucket: s3Bucket, Key: fireKey }));
    if (!object.Body) throw new Error('Corpo vazio');
    if ('transformToWebStream' in object.Body) {
      return Readable.fromWeb(object.Body.transformToWebStream() as Parameters<typeof Readable.fromWeb>[0]) as unknown as NodeJS.ReadableStream;
    }
    return object.Body as unknown as NodeJS.ReadableStream;
  } catch (error) {
    console.error('[queimadas] falha ao ler o CSV no S3:', error);
    throw new FireDataError('Não foi possível ler os focos de calor. Verifique a fonte configurada.', 502);
  }
}

async function readFireRecords(year: number, cameras: { latitude: number; longitude: number }[]): Promise<FireRecord[]> {
  if (!cameras.length) return [];
  const stream = await openFireSource();
  const reader = createInterface({ input: stream, crlfDelay: Infinity });
  const records: FireRecord[] = [];
  let headers: string[] | undefined;

  for await (const line of reader) {
    if (!headers) {
      headers = parseCsvLine(line).map((header) => normalize(header));
      continue;
    }
    const cells = parseCsvLine(line);
    const row = Object.fromEntries(headers.map((header, index) => [header, cells[index]?.trim() ?? '']));
    const date = parseDate(value(row, ['data_pas', 'data', 'timestamp']));
    const latitude = parseNumber(value(row, ['latitude', 'lat']));
    const longitude = parseNumber(value(row, ['longitude', 'lon', 'lng']));
    if (!date || date.getFullYear() !== year || latitude === undefined || longitude === undefined) continue;
    if (nearestCamera(latitude, longitude, cameras) > MAX_SCOPE_DISTANCE_KM) continue;
    records.push({ latitude, longitude, date, year, month: date.getMonth() + 1, frp: parseNumber(value(row, ['frp'])) ?? 0, dryDays: parseNumber(value(row, ['numero_dias_sem_chuva', 'dias_sem_chuva'])) ?? 0, fireRisk: parseNumber(value(row, ['risco_fogo', 'risco'])) ?? 0 });
  }
  return records;
}

function parseCsvLine(text: string): string[] {
  const row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const next = text[index + 1];
    if (character === '"' && quoted && next === '"') { field += '"'; index++; continue; }
    if (character === '"') { quoted = !quoted; continue; }
    if (character === ',' && !quoted) { row.push(field); field = ''; continue; }
    field += character;
  }
  row.push(field);
  return row;
}

function toSighting(row: SightingsRow): SightingRecord | undefined {
  const values = Object.fromEntries(Object.entries(row).map(([key, item]) => [normalize(key), item]));
  const date = parseDate(value(values, ['year', 'ano', 'date', 'data', 'timestamp', 'observed_at'])) ?? undefined;
  const latitude = parseNumber(value(values, ['latitude', 'lat']));
  const longitude = parseNumber(value(values, ['longitude', 'lon', 'lng', 'long']));
  if (!date || latitude === undefined || longitude === undefined) return undefined;
  const camera = value(values, ['camera', 'camera_id', 'id_camera', 'nome_camera', 'camera_nome']) || `${latitude.toFixed(2)}, ${longitude.toFixed(2)}`;
  return { latitude, longitude, date, camera };
}

function groupCameras(sightings: SightingRecord[]): { id: string; latitude: number; longitude: number }[] {
  const grouped = new Map<string, SightingRecord[]>();
  for (const sighting of sightings) grouped.set(sighting.camera, [...(grouped.get(sighting.camera) ?? []), sighting]);
  return [...grouped].map(([id, items]) => ({ id, latitude: average(items.map((item) => item.latitude)), longitude: average(items.map((item) => item.longitude)) }));
}

function buildDistanceBands(sightings: SightingRecord[], fires: FireRecord[]): FireAnalysis['byDistance'] {
  const counts = BANDS.map(() => 0);
  for (const sighting of sightings) {
    const distance = nearestFire(sighting.latitude, sighting.longitude, fires).distanceKm;
    const index = BANDS.findIndex((band) => distance <= band.max);
    counts[index === -1 ? BANDS.length - 1 : index]++;
  }
  return BANDS.map((band, index) => ({ band: band.label, rate: sightings.length ? Math.round((counts[index] / sightings.length) * 1000) / 10 : 0, cameraDays: counts[index] }));
}

function buildInsights(fires: FireRecord[], exposed: number, total: number, afterChange?: number): string[] {
  const insights = [`${formatPercentage(exposed, total)} dos avistamentos estão a até 5, 10 ou 25 km de um foco, conforme o raio selecionado.`];
  if (afterChange !== undefined) insights.push(`Nos locais com foco próximo, a variação de registros nos 30 dias após o primeiro foco foi de ${formatSignedPercentage(afterChange)}.`);
  if (!fires.length) insights.push('Não foram encontrados focos próximos aos locais monitorados para o período selecionado.');
  return insights;
}

function nearestCamera(latitude: number, longitude: number, cameras: { latitude: number; longitude: number }[]) {
  return cameras.reduce((best, camera) => Math.min(best, distanceKm(latitude, longitude, camera.latitude, camera.longitude)), Infinity);
}

function nearestFire(latitude: number, longitude: number, fires: FireRecord[]) {
  return { distanceKm: fires.reduce((best, fire) => Math.min(best, distanceKm(latitude, longitude, fire.latitude, fire.longitude)), Infinity) };
}

function countInWindow(sightings: SightingRecord[], camera: { id: string }, start: Date, end: Date): number {
  return sightings.filter((sighting) => sighting.camera === camera.id && sighting.date >= start && sighting.date < end).length;
}

function countSightingsForCamera(sightings: SightingRecord[], camera: { id: string }): number {
  return sightings.filter((sighting) => sighting.camera === camera.id).length;
}

function countByMonth(records: FireRecord[], month: number): number { return records.filter((record) => record.month === month).length; }
function countSightingsByMonth(records: SightingRecord[], month: number): number { return records.filter((record) => record.date.getMonth() + 1 === month).length; }
function addDays(date: Date, days: number): Date { return new Date(date.getTime() + days * 86_400_000); }
function average(values: number[]): number { return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0; }
function formatInt(value: number): string { return new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 }).format(value); }
function formatPercentage(value: number, total: number): string { return total ? `${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format((value / total) * 100)}%` : '—'; }
function formatSignedPercentage(value: number): string { return `${value > 0 ? '+' : value < 0 ? '−' : ''}${new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 }).format(Math.abs(value))}%`; }
function formatSigned(value: number): string { return `${value < 0 ? '−' : '+'}${new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(value))}`; }
function parseNumber(value: string | undefined): number | undefined { if (!value) return undefined; const parsed = Number(value.replace(',', '.')); return Number.isFinite(parsed) ? parsed : undefined; }
function parseDate(value: string | undefined): Date | undefined { if (!value) return undefined; const date = new Date(value.replace(' ', 'T')); return Number.isNaN(date.getTime()) ? undefined : date; }
function value(row: Record<string, string>, keys: string[]): string | undefined { return keys.map((key) => row[normalize(key)]).find((item) => item !== undefined && item !== ''); }
function normalize(value: string): string { return value.replace(/^\uFEFF/, '').normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase().trim(); }
function pearson(points: { x: number; y: number }[]): { r: number } | undefined { if (points.length < 3) return undefined; const mx = average(points.map((point) => point.x)); const my = average(points.map((point) => point.y)); const covariance = points.reduce((sum, point) => sum + (point.x - mx) * (point.y - my), 0); const vx = points.reduce((sum, point) => sum + (point.x - mx) ** 2, 0); const vy = points.reduce((sum, point) => sum + (point.y - my) ** 2, 0); return vx && vy ? { r: covariance / Math.sqrt(vx * vy) } : undefined; }
function distanceKm(lat1: number, lon1: number, lat2: number, lon2: number): number { const radians = Math.PI / 180; const dLat = (lat2 - lat1) * radians; const dLon = (lon2 - lon1) * radians; const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * radians) * Math.cos(lat2 * radians) * Math.sin(dLon / 2) ** 2; return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a)); }
