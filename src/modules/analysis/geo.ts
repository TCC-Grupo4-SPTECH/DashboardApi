/*
 * Geometria mínima para o GeoJSON de desmatamento (sem dependências externas).
 * Trabalha em graus (lon/lat) e converte para km com uma projeção local equiretangular,
 * suficiente para distâncias de até algumas dezenas de km no Pantanal.
 */

export type Position = [number, number]; // [lon, lat]
export type Ring = Position[];

/** Uma parte poligonal (anel externo + buracos) com caixa envolvente e área pré-calculadas. */
export interface Part {
  rings: Ring[];
  bbox: [number, number, number, number]; // minLon, minLat, maxLon, maxLat
  hectares: number;
  yearStart?: number;
  yearEnd?: number;
  areas: number;
}

const KM_PER_DEG_LAT = 110.574;
const KM_PER_DEG_LON_AT_EQUATOR = 111.32;

const kmPerDegLon = (lat: number): number => KM_PER_DEG_LON_AT_EQUATOR * Math.cos((lat * Math.PI) / 180);

export function bboxOf(rings: Ring[]): [number, number, number, number] {
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  for (const [lon, lat] of rings[0] ?? []) {
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
  }
  return [minLon, minLat, maxLon, maxLat];
}

/** Área (ha) de um anel pela fórmula do cadarço, em coordenadas projetadas localmente. */
function ringAreaHectares(ring: Ring): number {
  if (ring.length < 4) return 0;
  const lat0 = ring.reduce((total, point) => total + point[1], 0) / ring.length;
  const kx = kmPerDegLon(lat0);
  let twiceArea = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Position;
    const [xj, yj] = ring[j] as Position;
    twiceArea += xj * kx * (yi * KM_PER_DEG_LAT) - xi * kx * (yj * KM_PER_DEG_LAT);
  }
  return (Math.abs(twiceArea) / 2) * 100; // km² -> ha
}

export function partHectares(rings: Ring[]): number {
  const [outer, ...holes] = rings;
  if (!outer) return 0;
  return Math.max(0, ringAreaHectares(outer) - holes.reduce((total, hole) => total + ringAreaHectares(hole), 0));
}

function inRing(lon: number, lat: number, ring: Ring): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i] as Position;
    const [xj, yj] = ring[j] as Position;
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function partContains(part: Part, lon: number, lat: number): boolean {
  const [minLon, minLat, maxLon, maxLat] = part.bbox;
  if (lon < minLon || lon > maxLon || lat < minLat || lat > maxLat) return false;
  const [outer, ...holes] = part.rings;
  if (!outer || !inRing(lon, lat, outer)) return false;
  return !holes.some((hole) => inRing(lon, lat, hole));
}

/** Distância (km) de um ponto à borda de um anel. */
function distanceToRingKm(lon: number, lat: number, ring: Ring): number {
  const kx = kmPerDegLon(lat);
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, ay] = ring[j] as Position;
    const [bx, by] = ring[i] as Position;
    const px = (lon - ax) * kx;
    const py = (lat - ay) * KM_PER_DEG_LAT;
    const dx = (bx - ax) * kx;
    const dy = (by - ay) * KM_PER_DEG_LAT;
    const lengthSquared = dx * dx + dy * dy;
    const t = lengthSquared === 0 ? 0 : Math.max(0, Math.min(1, (px * dx + py * dy) / lengthSquared));
    const distance = Math.hypot(px - t * dx, py - t * dy);
    if (distance < best) best = distance;
  }
  return best;
}

/** Menor distância (km) entre o ponto e a caixa envolvente: limite inferior barato para descartar partes. */
function bboxDistanceKm(lon: number, lat: number, bbox: Part['bbox']): number {
  const dLon = Math.max(bbox[0] - lon, 0, lon - bbox[2]);
  const dLat = Math.max(bbox[1] - lat, 0, lat - bbox[3]);
  return Math.hypot(dLon * kmPerDegLon(lat), dLat * KM_PER_DEG_LAT);
}

export interface PointProximity {
  inside: boolean;
  /** Distância à borda do desmatamento mais próximo; 0 se estiver dentro; `maxKm` se não houver nenhum por perto. */
  distanceKm: number;
}

export function proximity(parts: Part[], lon: number, lat: number, maxKm: number): PointProximity {
  let best = maxKm;
  for (const part of parts) {
    if (bboxDistanceKm(lon, lat, part.bbox) >= best) continue;
    if (partContains(part, lon, lat)) return { inside: true, distanceKm: 0 };
    for (const ring of part.rings) {
      const distance = distanceToRingKm(lon, lat, ring);
      if (distance < best) best = distance;
    }
  }
  return { inside: false, distanceKm: best };
}

/**
 * Fração (0–1) do círculo de raio `radiusKm` coberta por desmatamento.
 * Amostra uma grade regular dentro do círculo e testa cada ponto, o que já trata sobreposição entre partes.
 */
export function coveredFraction(parts: Part[], lon: number, lat: number, radiusKm: number, steps = 40): number {
  const dLat = radiusKm / KM_PER_DEG_LAT;
  const dLon = radiusKm / kmPerDegLon(lat);
  const candidates = parts.filter(
    (part) =>
      part.bbox[0] <= lon + dLon && part.bbox[2] >= lon - dLon && part.bbox[1] <= lat + dLat && part.bbox[3] >= lat - dLat,
  );
  if (candidates.length === 0) return 0;

  let samples = 0;
  let covered = 0;
  for (let i = 0; i < steps; i++) {
    for (let j = 0; j < steps; j++) {
      const x = ((i + 0.5) / steps) * 2 - 1;
      const y = ((j + 0.5) / steps) * 2 - 1;
      if (x * x + y * y > 1) continue;
      samples++;
      const sampleLon = lon + x * dLon;
      const sampleLat = lat + y * dLat;
      if (candidates.some((part) => partContains(part, sampleLon, sampleLat))) covered++;
    }
  }
  return samples === 0 ? 0 : covered / samples;
}

export function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

export function pearson(points: { x: number; y: number }[]): { slope: number; intercept: number; r: number } | undefined {
  const n = points.length;
  if (n < 3) return undefined;
  const meanX = points.reduce((total, p) => total + p.x, 0) / n;
  const meanY = points.reduce((total, p) => total + p.y, 0) / n;
  let covariance = 0;
  let varianceX = 0;
  let varianceY = 0;
  for (const p of points) {
    covariance += (p.x - meanX) * (p.y - meanY);
    varianceX += (p.x - meanX) ** 2;
    varianceY += (p.y - meanY) ** 2;
  }
  if (varianceX === 0 || varianceY === 0) return undefined;
  const slope = covariance / varianceX;
  return { slope, intercept: meanY - slope * meanX, r: covariance / Math.sqrt(varianceX * varianceY) };
}
