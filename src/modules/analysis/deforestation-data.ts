import { readFile } from 'node:fs/promises';
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { env } from '../../config/env.js';
import { bboxOf, partHectares, type Part, type Ring } from './geo.js';

export class DeforestationDataError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export interface DeforestationDataset {
  parts: Part[];
  features: number;
  /** Soma de `num_areas`: quantas áreas individuais foram agregadas nos polígonos. */
  areas: number;
  loadedAt: Date;
}

type Geometry =
  | { type: 'Polygon'; coordinates: Ring[] }
  | { type: 'MultiPolygon'; coordinates: Ring[][] };

interface RawFeature {
  geometry?: Geometry | null;
  properties?: { num_areas?: number; ano_inicial?: number; ano_final?: number } | null;
}

/** Converte o texto do GeoJSON em partes poligonais prontas para consulta. */
export function parseDeforestation(text: string): DeforestationDataset {
  const collection = JSON.parse(text) as { type?: string; features?: RawFeature[] };
  if (collection.type !== 'FeatureCollection' || !Array.isArray(collection.features)) {
    throw new Error('O arquivo de desmatamento não é um GeoJSON FeatureCollection.');
  }

  const parts: Part[] = [];
  let areas = 0;

  for (const feature of collection.features) {
    const geometry = feature.geometry;
    if (!geometry) continue;

    const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : [];
    const featureAreas = feature.properties?.num_areas ?? 1;
    areas += featureAreas;

    for (const rings of polygons) {
      if (!rings[0]?.length) continue;
      parts.push({
        rings,
        bbox: bboxOf(rings),
        hectares: partHectares(rings),
        yearStart: feature.properties?.ano_inicial,
        yearEnd: feature.properties?.ano_final,
        // Um MultiPolygon divide o `num_areas` entre as suas partes.
        areas: featureAreas / polygons.length,
      });
    }
  }

  return { parts, features: collection.features.length, areas, loadedAt: new Date() };
}

const TTL_MS = 60 * 60 * 1000;

let cache: { dataset: DeforestationDataset; expiresAt: number } | undefined;
let inFlight: Promise<DeforestationDataset> | undefined;
let client: S3Client | undefined;

async function readSource(): Promise<string> {
  // Em desenvolvimento dá para apontar para o arquivo local e dispensar credenciais AWS.
  const localPath = process.env.DEFORESTATION_LOCAL_PATH?.trim();
  if (localPath) return readFile(localPath, 'utf8');

  const { region, s3Bucket, deforestationKey } = env.aws;
  if (!region || !s3Bucket) {
    throw new DeforestationDataError('AWS_REGION e AWS_S3_BUCKET devem estar configurados para a análise de desmatamento.', 503);
  }

  client ??= new S3Client({ region });
  try {
    const object = await client.send(new GetObjectCommand({ Bucket: s3Bucket, Key: deforestationKey }));
    if (!object.Body) throw new Error('Corpo vazio');
    return await object.Body.transformToString();
  } catch (error) {
    console.error('[desmatamento] falha ao ler do S3:', error);
    throw new DeforestationDataError('Não foi possível ler o GeoJSON de desmatamento no S3. Verifique bucket, chave e credenciais.', 502);
  }
}

/** Carrega (e mantém em memória por 1 hora) o GeoJSON de desmatamento. */
export function getDeforestationDataset(): Promise<DeforestationDataset> {
  if (cache && cache.expiresAt > Date.now()) return Promise.resolve(cache.dataset);

  inFlight ??= readSource()
    .then((text) => {
      const dataset = parseDeforestation(text);
      cache = { dataset, expiresAt: Date.now() + TTL_MS };
      return dataset;
    })
    .finally(() => {
      inFlight = undefined;
    });

  return inFlight;
}
