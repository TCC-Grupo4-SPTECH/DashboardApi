import { MysqlSightingsRepository, type SightingsRepository } from '../dashboard/mysql-sightings.repository.js';
import { getDeforestationDataset } from './deforestation-data.js';
import { coveredFraction, median, pearson, proximity, type Part } from './geo.js';
import { toSighting, type Sighting } from './sighting-fields.js';

export const ALLOWED_RADII_KM = [1, 5, 10] as const;

/** Distância máxima procurada ao redor de cada avistamento. Acima disso, o valor é limitado a este teto. */
const MAX_SEARCH_KM = 60;

export type Tone = 'neutral' | 'alert' | 'positive';
export type Status = 'alert' | 'warn' | 'ok';

export interface AnalysisKpi {
  label: string;
  value: string;
  hint: string;
  tone: Tone;
}

export interface DeforestationAnalysis {
  radiusKm: number;
  kpis: AnalysisKpi[];
  yearly: { year: number; sightings: number; outsideHabitatPct: number | null }[];
  byDistance: { band: string; count: number; share: number }[];
  scatter: { camera: string; x: number; y: number; distanceBand: string }[];
  regression: { slope: number; intercept: number; r: number } | null;
  cameras: {
    id: string;
    lat: number;
    lon: number;
    percent: number;
    hectares: number;
    sightings: number;
    outsideHabitatPct: number | null;
    distanceKm: number;
    distanceBand: string;
  }[];
  table: {
    columns: string[];
    rows: { camera: string; cells: string[]; status: Status; statusLabel: string }[];
  };
  insights: string[];
  source: { sightings: number; polygons: number; areas: number; hectares: number; loadedAt: string };
}

const nf = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const nf2 = new Intl.NumberFormat('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nfInt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });

const BANDS: { band: string; max: number }[] = [
  { band: 'Dentro', max: -1 },
  { band: '0–1 km', max: 1 },
  { band: '1–5 km', max: 5 },
  { band: '5–10 km', max: 10 },
  { band: '10–25 km', max: 25 },
  { band: '> 25 km', max: Infinity },
];

function bandIndex(near: { inside: boolean; distanceKm: number }): number {
  if (near.inside) return 0;
  const index = BANDS.findIndex((band, position) => position > 0 && near.distanceKm <= band.max);
  return index === -1 ? BANDS.length - 1 : index;
}

interface Place {
  id: string;
  lat: number;
  lon: number;
  sightings: Sighting[];
}

/** Agrupa avistamentos por câmera (se houver coluna) ou por célula de ~1 km (0,01°). */
function groupIntoPlaces(sightings: Sighting[]): Place[] {
  const groups = new Map<string, Sighting[]>();
  for (const sighting of sightings) {
    const key = sighting.camera ?? `${sighting.lat.toFixed(2)}, ${sighting.lon.toFixed(2)}`;
    const group = groups.get(key);
    if (group) group.push(sighting);
    else groups.set(key, [sighting]);
  }

  return [...groups.entries()].map(([id, items]) => ({
    id,
    lat: items.reduce((total, item) => total + item.lat, 0) / items.length,
    lon: items.reduce((total, item) => total + item.lon, 0) / items.length,
    sightings: items,
  }));
}

export class DeforestationAnalysisService {
  private readonly proximityCache = new Map<string, { inside: boolean; distanceKm: number }>();
  private proximityCacheOwner?: Part[];

  constructor(private readonly repository: SightingsRepository = new MysqlSightingsRepository()) {}

  async getAnalysis(radiusKm: number): Promise<DeforestationAnalysis> {
    const [dataset, rows] = await Promise.all([getDeforestationDataset(), this.repository.getSightings()]);
    const { parts } = dataset;
    const sightings = rows.flatMap((row) => toSighting(row) ?? []);

    // O cache de distâncias só vale para o dataset carregado; se o GeoJSON for recarregado, recomeça.
    if (this.proximityCacheOwner !== parts) {
      this.proximityCache.clear();
      this.proximityCacheOwner = parts;
    }

    const near = (lat: number, lon: number) => {
      const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
      let result = this.proximityCache.get(key);
      if (!result) {
        result = proximity(parts, lon, lat, MAX_SEARCH_KM);
        this.proximityCache.set(key, result);
      }
      return result;
    };

    // --- por avistamento
    const distances = sightings.map((sighting) => near(sighting.lat, sighting.lon));
    const total = sightings.length;
    const insideCount = distances.filter((item) => item.inside).length;
    const affectedCount = distances.filter((item) => item.distanceKm <= radiusKm).length;
    const medianDistance = median(distances.map((item) => item.distanceKm));

    const byDistance = BANDS.map(({ band }) => ({ band, count: 0, share: 0 }));
    for (const item of distances) (byDistance[bandIndex(item)] as { count: number }).count++;
    for (const item of byDistance) item.share = total === 0 ? 0 : Math.round((item.count / total) * 1000) / 10;

    const habitatKnown = sightings.filter((item) => item.insideHabitat !== undefined);
    const outsideHabitat = habitatKnown.filter((item) => item.insideHabitat === false).length;

    // --- por ano
    const years = sightings.flatMap((item) => item.year ?? []);
    const yearly: DeforestationAnalysis['yearly'] = [];
    if (years.length) {
      for (let year = Math.min(...years); year <= Math.max(...years); year++) {
        const inYear = sightings.filter((item) => item.year === year);
        const known = inYear.filter((item) => item.insideHabitat !== undefined);
        yearly.push({
          year,
          sightings: inYear.length,
          outsideHabitatPct: known.length ? Math.round((known.filter((item) => item.insideHabitat === false).length / known.length) * 1000) / 10 : null,
        });
      }
    }

    // --- por câmera/local
    const areaHectares = Math.PI * radiusKm * radiusKm * 100;
    const places = groupIntoPlaces(sightings).map((place) => {
      const fraction = coveredFraction(parts, place.lon, place.lat, radiusKm);
      const known = place.sightings.filter((item) => item.insideHabitat !== undefined);
      return {
        place,
        percent: Math.round(fraction * 1000) / 10,
        hectares: fraction * areaHectares,
        count: place.sightings.length,
        outsidePct: known.length ? (known.filter((item) => item.insideHabitat === false).length / known.length) * 100 : null,
        distanceKm: median(place.sightings.map((item) => near(item.lat, item.lon).distanceKm)),
        distanceBand: BANDS[
          place.sightings
            .map((item) => bandIndex(near(item.lat, item.lon)))
            .sort((a, b) =>
              place.sightings.filter((sighting) => bandIndex(near(sighting.lat, sighting.lon)) === b).length
              - place.sightings.filter((sighting) => bandIndex(near(sighting.lat, sighting.lon)) === a).length,
            )[0] ?? 0
        ]?.band ?? BANDS[BANDS.length - 1].band,
      };
    });
    places.sort((a, b) => b.percent - a.percent);

    const scatter = places.map((item) => ({
      camera: item.place.id,
      x: item.percent,
      y: item.count,
      distanceBand: item.distanceBand,
    }));
    const regression = pearson(scatter);

    const table: DeforestationAnalysis['table'] = {
      columns: [`% desmatado (${radiusKm} km)`, 'Hectares no raio', 'Avistamentos', '% fora do habitat'],
      rows: places.slice(0, 50).map((item) => {
        const status: Status = item.percent >= 15 ? 'alert' : item.percent >= 8 ? 'warn' : 'ok';
        return {
          camera: item.place.id,
          cells: [
            `${nf.format(item.percent)}%`,
            nfInt.format(Math.round(item.hectares)),
            nfInt.format(item.count),
            item.outsidePct === null ? '—' : `${nf.format(item.outsidePct)}%`,
          ],
          status,
          statusLabel: status === 'alert' ? 'Muito impactada' : status === 'warn' ? 'Impactada' : 'Preservada',
        };
      }),
    };

    const hectares = parts.reduce((sum, part) => sum + part.hectares, 0);
    const pct = (count: number) => (total === 0 ? '—' : `${nf.format((count / total) * 100)}%`);
    const signedR = (value: number) => `${value < 0 ? '−' : '+'}${nf2.format(Math.abs(value))}`;
    const startYears = parts.flatMap((part) => part.yearStart ?? []);
    const endYears = parts.flatMap((part) => part.yearEnd ?? []);

    const kpis: AnalysisKpi[] = [
      {
        label: 'DESMATAMENTO MAPEADO',
        value: `${nfInt.format(Math.round(hectares))} ha`,
        hint: `${nfInt.format(dataset.areas)} áreas em ${nfInt.format(dataset.features)} polígonos${startYears.length ? ` · ${Math.min(...startYears)}–${Math.max(...endYears)}` : ''}`,
        tone: 'neutral',
      },
      {
        label: 'AVISTAMENTOS EM ÁREAS AFETADAS',
        value: pct(affectedCount),
        hint: `${nfInt.format(affectedCount)} de ${nfInt.format(total)} dentro ou a até ${radiusKm} km de desmatamento`,
        tone: 'neutral',
      },
      {
        label: 'AVISTAMENTOS DENTRO DO DESMATAMENTO',
        value: pct(insideCount),
        hint: `${nfInt.format(insideCount)} registros sobre polígonos desmatados`,
        tone: insideCount > 0 ? 'alert' : 'neutral',
      },
      {
        label: 'AVISTAMENTOS FORA DO HABITAT',
        value: habitatKnown.length ? `${nf.format((outsideHabitat / habitatKnown.length) * 100)}%` : '—',
        hint: habitatKnown.length ? `${nfInt.format(outsideHabitat)} avistamentos marcados fora do habitat` : 'coluna "habitat" sem dados',
        tone: outsideHabitat > 0 ? 'alert' : 'neutral',
      },
      {
        label: 'DISTÂNCIA MEDIANA À BORDA',
        value: total ? `${nf.format(medianDistance)} km` : '—',
        hint: `do avistamento ao desmatamento mais próximo (limite de ${MAX_SEARCH_KM} km)`,
        tone: 'neutral',
      },
      {
        label: 'CORRELAÇÃO ESPACIAL',
        value: regression ? `r = ${signedR(regression.r)}` : '—',
        hint: regression
          ? `% desmatado em ${radiusKm} km × avistamentos por câmera (n = ${scatter.length})`
          : 'precisa de ao menos 3 câmeras/locais com variação',
        tone: regression && regression.r < -0.5 ? 'alert' : 'neutral',
      },
    ];

    const insights: string[] = [];
    if (total) {
      insights.push(
        `${pct(affectedCount)} dos avistamentos ocorrem dentro ou a até ${radiusKm} km de áreas desmatadas; a distância mediana até a borda é de ${nf.format(medianDistance)} km.`,
      );
    }
    if (regression) {
      const strength = Math.abs(regression.r) < 0.3 ? 'fraca' : Math.abs(regression.r) < 0.6 ? 'moderada' : 'forte';
      insights.push(
        `Entre ${scatter.length} câmeras/locais, a associação entre % desmatado no entorno e número de avistamentos é ${strength} (r = ${signedR(regression.r)}), ${regression.r < 0 ? 'com menos registros onde há mais desmatamento' : 'sem queda de registros onde há mais desmatamento'}.`,
      );
    }
    if (habitatKnown.length) {
      insights.push(`${nf.format((outsideHabitat / habitatKnown.length) * 100)}% dos avistamentos foram marcados como fora do habitat.`);
    }
    insights.push(
      'Atenção: os polígonos são agregados e simplificados (sem o ano de cada desmatamento) e os avistamentos não estão normalizados por esforço de câmera. Trate como indício, não como prova de causa.',
    );

    return {
      radiusKm,
      kpis,
      yearly,
      byDistance,
      scatter,
      regression: regression ?? null,
      cameras: places.map((item) => ({
        id: item.place.id,
        lat: item.place.lat,
        lon: item.place.lon,
        percent: item.percent,
        hectares: Math.round(item.hectares),
        sightings: item.count,
        outsideHabitatPct: item.outsidePct === null ? null : Math.round(item.outsidePct * 10) / 10,
        distanceKm: Math.round(item.distanceKm * 10) / 10,
        distanceBand: item.distanceBand,
      })),
      table,
      insights,
      source: {
        sightings: total,
        polygons: dataset.features,
        areas: dataset.areas,
        hectares: Math.round(hectares),
        loadedAt: dataset.loadedAt.toISOString(),
      },
    };
  }
}
